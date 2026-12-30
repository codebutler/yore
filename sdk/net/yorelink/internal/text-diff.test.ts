import { test, expect, describe } from "bun:test";
import { computeTextDiff, applyTextDiff, adjustCaretAcrossDelta } from "./text-diff.ts";

describe("computeTextDiff", () => {
  test("identical strings → null", () => {
    expect(computeTextDiff("hello", "hello")).toBeNull();
    expect(computeTextDiff("", "")).toBeNull();
  });

  test("pure append", () => {
    expect(computeTextDiff("ab", "abcd")).toEqual({ start: 2, delLen: 0, insStr: "cd" });
  });

  test("pure prefix insert", () => {
    expect(computeTextDiff("cd", "abcd")).toEqual({ start: 0, delLen: 0, insStr: "ab" });
  });

  test("middle insert", () => {
    expect(computeTextDiff("ad", "abcd")).toEqual({ start: 1, delLen: 0, insStr: "bc" });
  });

  test("middle delete", () => {
    expect(computeTextDiff("abcd", "ad")).toEqual({ start: 1, delLen: 2, insStr: "" });
  });

  test("replace", () => {
    expect(computeTextDiff("axxd", "abcd")).toEqual({ start: 1, delLen: 2, insStr: "bc" });
  });

  test("clear to empty", () => {
    expect(computeTextDiff("abc", "")).toEqual({ start: 0, delLen: 3, insStr: "" });
  });
});

// Minimal fake Y.Text: an internal string mutated by delete/insert inside a
// transact, so we can assert applyTextDiff reproduces `next` exactly.
function fakeYText(initial: string) {
  const t = {
    s: initial,
    delete(start: number, len: number) {
      t.s = t.s.slice(0, start) + t.s.slice(start + len);
    },
    insert(start: number, str: string) {
      t.s = t.s.slice(0, start) + str + t.s.slice(start);
    },
    doc: {
      transact(fn: () => void) {
        fn();
      },
    },
  };
  return t;
}

describe("applyTextDiff", () => {
  for (const [prev, next] of [
    ["", "hello world"],
    ["hello world", "hello brave world"],
    ["hello brave world", "hello world"],
    ["the quick brown fox", "the slow brown fox"],
    ["abc", ""],
    ["<p>hi</p>", "<p>hi there</p>"],
  ]) {
    test(`${JSON.stringify(prev)} → ${JSON.stringify(next)}`, () => {
      const yt = fakeYText(prev);
      applyTextDiff(yt, prev, next);
      expect(yt.s).toBe(next);
    });
  }

  test("no-op on identical", () => {
    let transacts = 0;
    const yt = fakeYText("same");
    yt.doc.transact = (fn) => {
      transacts++;
      fn();
    };
    applyTextDiff(yt, "same", "same");
    expect(transacts).toBe(0);
    expect(yt.s).toBe("same");
  });
});

describe("adjustCaretAcrossDelta", () => {
  test("insert before caret shifts both ends right", () => {
    // Insert 3 chars at pos 0, caret was at [5,5].
    expect(adjustCaretAcrossDelta(5, 5, [{ insert: "abc" }])).toEqual([8, 8]);
  });

  test("insert after caret leaves caret put", () => {
    expect(adjustCaretAcrossDelta(2, 2, [{ retain: 5 }, { insert: "xyz" }])).toEqual([2, 2]);
  });

  test("delete before caret pulls it left", () => {
    expect(adjustCaretAcrossDelta(6, 6, [{ delete: 2 }])).toEqual([4, 4]);
  });

  test("delete spanning caret clamps to deletion start", () => {
    expect(adjustCaretAcrossDelta(3, 3, [{ delete: 10 }])).toEqual([0, 0]);
  });

  test("selection range tracked across a mid insert", () => {
    // caret [2,6], insert 2 chars at pos 4 → end shifts, start stays.
    expect(adjustCaretAcrossDelta(2, 6, [{ retain: 4 }, { insert: "ab" }])).toEqual([2, 8]);
  });
});

import { Y } from "../../../../vendor/yjs/yjs.mjs";
import { applyTokenSplices, applyWordDiff, tokenSplices } from "./text-diff.ts";

function spliced(prev: string, splices: ReturnType<typeof tokenSplices>) {
  let s = prev;
  const t = {
    delete(at: number, n: number) {
      s = s.slice(0, at) + s.slice(at + n);
    },
    insert(at: number, text: string) {
      s = s.slice(0, at) + text + s.slice(at);
    },
  };
  applyTokenSplices(t, splices);
  return s;
}

describe("tokenSplices", () => {
  test("identical → no splices", () => {
    expect(tokenSplices("a b", "a b")).toEqual([]);
  });

  test("a rename replaces whole identifiers only, leaving the text between alone", () => {
    const prev = "Button1_Click() {\n  x = 1\n  y = 2\n}\nButton1_GotFocus() {\n}\n";
    const next = prev.replaceAll("Button1_", "OK_");
    const splices = tokenSplices(prev, next);
    expect(splices).toEqual([
      { at: 0, del: "Button1_Click".length, ins: "OK_Click" },
      { at: prev.indexOf("Button1_GotFocus"), del: "Button1_GotFocus".length, ins: "OK_GotFocus" },
    ]);
    expect(spliced(prev, splices)).toBe(next);
  });

  test("insertions and deletions round-trip", () => {
    const cases = [
      ["", "class A {\n}\n"],
      ["class A {\n}\n", ""],
      ["a(b, c)", "a(b, d, c)"],
      ["x = 1\ny = 2\nz = 3\n", "y = 2\nz = 4\nw = 5\n"],
      ["foo bar baz", "baz bar foo"],
    ];
    for (const [prev, next] of cases) expect(spliced(prev, tokenSplices(prev, next))).toBe(next);
  });

  test("too many edits falls back to one splice that still round-trips", () => {
    const prev = Array.from({ length: 50 }, (_, i) => `a${String(i)}`).join(" ");
    const next = Array.from({ length: 50 }, (_, i) => `b${String(i)}`).join(" ");
    const splices = tokenSplices(prev, next, 3);
    expect(splices.length).toBe(1);
    expect(spliced(prev, splices)).toBe(next);
  });
});

test("tokenSplices round-trips random edits", () => {
  let seed = 7;
  const rand = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const words = ["a", "bb", "Foo_1", " ", "\n", "(", ")", ".", "x"];
  const gen = () => Array.from({ length: rand(30) }, () => words[rand(words.length)]).join("");
  for (let i = 0; i < 500; i++) {
    const prev = gen();
    const next = gen();
    expect(spliced(prev, tokenSplices(prev, next))).toBe(next);
  }
});

test("applyWordDiff changes only the words of an edit in several places", () => {
  const doc = new Y.Doc();
  const text = doc.getText("t");
  const write = (prev: string, next: string) => {
    if (!text.length) text.insert(0, prev);
    const changes: number[] = [];
    const observe = (event: Y.YTextEvent) => changes.push(event.delta.length);
    text.observe(observe);
    applyWordDiff(text, prev, next);
    text.unobserve(observe);
    expect(text.toString()).toBe(next);
    return changes;
  };
  // Skip, insert, skip, insert: the words between are not touched.
  expect(write("<p>some words</p>", "<p><b>some words</b></p>")).toEqual([4]);
  expect(write("<p><b>some words</b></p>", "<p><b>some words</b></p>")).toEqual([]);
  write("<p><b>some words</b></p>", "");
  write("", "<p>new</p>");
  doc.destroy();
});

test("an edit never cuts a character of two units", () => {
  // They share their first half, or their second.
  const edits = [
    ["\u{1F600}", "\u{1F601}\u{1F600}"],
    ["\u{1F601}\u{1F600}", "\u{1F600}"],
    ["\u{1F600} and \u{1F600}", "\u{1F601} and \u{1F602}"],
    ["a\u{1F600}b", "a\u{1FA00}b"],
    ["\u{1F600}\u{1F600}", "\u{1F600}"],
    ["\u{1F600}", ""],
  ] as const;
  for (const apply of [applyTextDiff, applyWordDiff])
    for (const [prev, next] of edits) {
      const doc = new Y.Doc();
      const other = new Y.Doc();
      const text = doc.getText("t");
      text.insert(0, prev);
      apply(text, prev, next);
      Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
      expect(text.toString()).toBe(next);
      expect(other.getText("t").toString()).toBe(next);
      doc.destroy();
      other.destroy();
    }
});
