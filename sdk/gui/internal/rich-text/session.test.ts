import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { richFontRuns } from "./font-state.ts";
import { expect, test } from "bun:test";
import { RichEditingSession, type RichEditingCommand } from "./session.ts";
import { wordProcessorPolicy } from "../../../platform/renderer/rich-text-policy.ts";
import { parseRichHtml } from "../../../platform/renderer/rich-text-html.ts";
import type { RichTextTreeNode } from "../../../platform/renderer/rich-text-contract.ts";

const options = { policy: wordProcessorPolicy(() => false) };
const apply = (owner: RichEditingSession, command: RichEditingCommand, readOnly = false) => {
  const before = owner.snapshot();
  return owner.apply(
    { session: before.session, baseRevision: before.state.revision, command },
    readOnly,
  );
};

test("rich session projects its tree through the existing editing protocol and shared history", () => {
  const owner = new RichEditingSession("<P>ab</P>", options);
  const selected = apply(owner, { type: "select", selection: { anchor: 2, focus: 0 } });
  expect(selected.selectionChanged).toBe(true);
  expect(selected.documentChanged).toBe(false);
  const formatted = apply(owner, {
    type: "mark",
    label: "Bold",
    mark: "bold",
    enabled: true,
    range: { from: 0, to: 2 },
  });
  expect(formatted.state.text).toBe("ab\n");
  expect(formatted.document.current.html).toBe("<p><b>ab</b></p>");
  expect(formatted.documentChanged).toBe(true);
  expect(formatted.selectionChanged).toBe(false);
  const replaced = apply(owner, {
    type: "replace",
    label: "Replace",
    range: { from: 0, to: 2 },
    content: { type: "text", text: "א👩🏽‍💻" },
  });
  expect(replaced.state.text).toBe("א👩🏽‍💻\n");
  expect(replaced.state.selection).toEqual({ anchor: 8, focus: 8 });
  expect(replaced.sequence).toBeGreaterThan(formatted.sequence);
  expect(apply(owner, { type: "undo" }).document.current).toBe(formatted.document.current);
  expect(apply(owner, { type: "undo" }).document.current.source).toBe("<P>ab</P>");
  expect(apply(owner, { type: "redo" }).document.current).toBe(formatted.document.current);
  const beforeRead = owner.snapshot();
  expect(apply(owner, { type: "read" }).sequence).toBe(beforeRead.sequence);
  expect(Object.isFrozen(beforeRead.state)).toBe(true);
});

test("a delayed command cannot target a newer revision or a replacement mounted owner", () => {
  const owner = new RichEditingSession("old", options);
  const before = owner.snapshot();
  const pending = {
    session: before.session,
    baseRevision: before.state.revision,
    command: {
      type: "replace",
      label: "Paste",
      range: { from: 0, to: 0 },
      content: { type: "text", text: "late" },
    } as const,
  };
  apply(owner, { type: "select", selection: { anchor: 1, focus: 1 } });
  expect(() => owner.apply(pending)).toThrow("stale base revision");
  expect(owner.snapshot().state.text).toBe("old");
  owner.dispose();
  owner.dispose();
  expect(owner.snapshot().ended).toBe(true);
  expect(() => owner.apply(pending)).toThrow("inactive mounted session");
  const replacement = new RichEditingSession("old", options);
  expect(() => replacement.apply(pending)).toThrow("inactive mounted session");
  expect(replacement.snapshot().document.undo).toHaveLength(0);
});

test("read-only rejects mutations and undo but permits selection and reads", () => {
  const owner = new RichEditingSession("abc", options);
  for (const command of [
    {
      type: "replace",
      label: "Insert",
      range: { from: 0, to: 0 },
      content: { type: "text", text: "x" },
    },
    { type: "mark", label: "Bold", mark: "bold", enabled: true, range: { from: 0, to: 1 } },
    { type: "undo" },
    { type: "redo" },
  ] as const)
    expect(() => apply(owner, command, true)).toThrow("read only");
  expect(
    apply(owner, { type: "select", selection: { anchor: 0, focus: 3 } }, true).state.selection,
  ).toEqual({ anchor: 0, focus: 3 });
  expect(apply(owner, { type: "read" }, true).state.text).toBe("abc");
  expect(owner.snapshot().document.undo).toHaveLength(0);
});

test("policy failure during HTML insertion preserves exact failure and both owner projections", () => {
  const failure = { kind: "policy failure" };
  const owner = new RichEditingSession("abc", {
    policy: {
      ...options.policy,
      allowUrl: () => {
        // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
        // oxlint-disable-next-line typescript/only-throw-error
        throw failure;
      },
    },
  });
  const before = owner.snapshot();
  let caught: unknown;
  try {
    apply(owner, {
      type: "replace",
      label: "Paste",
      range: { from: 0, to: 0 },
      content: { type: "html", html: '<a href="https://example.test/">x</a>' },
    });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(failure);
  expect(owner.snapshot().document).toBe(before.document);
  expect(owner.snapshot().state).toEqual(before.state);
  expect(owner.snapshot().sequence).toBe(before.sequence);
});

test("composition updates remain provisional and commit one history step", () => {
  const owner = new RichEditingSession("<P><b>abc</b></P>", options);
  apply(owner, { type: "select", selection: { anchor: 2, focus: 1 } });
  const original = owner.snapshot().document;
  const first = apply(owner, { type: "preedit", text: "に", start: 1, length: 0 });
  expect(first.document).toBe(original);
  expect(first.documentChanged).toBe(false);
  expect(first.presentation.html).toBe("<p><b>aにc</b></p>");
  expect(first.state.composing).toEqual({ start: 1, end: 2 });
  const second = apply(owner, { type: "preedit", text: "日本", start: 0, length: 2 });
  expect(second.document).toBe(original);
  expect(second.presentation.html).toBe("<p><b>a日本c</b></p>");
  expect(second.state.selection).toEqual({ anchor: 1, focus: 3 });
  expect(second.state.revision).toBeGreaterThan(first.state.revision);
  const committed = apply(owner, { type: "commit-composition", text: "日本語" });
  expect(committed.documentChanged).toBe(true);
  expect(committed.state.composing).toBeNull();
  expect(committed.document.current.html).toBe("<p><b>a日本語c</b></p>");
  expect(committed.document.undo.map((entry) => entry.label)).toEqual(["Composition"]);
  expect(committed.state.selection).toEqual({ anchor: 4, focus: 4 });
  const undone = apply(owner, { type: "undo" });
  expect(undone.document.current).toBe(original.current);
  expect(undone.state.revision).toBeGreaterThan(committed.state.revision);
  expect(apply(owner, { type: "redo" }).document.current).toBe(committed.document.current);
});

test("composition cancellation restores original directional selection and is allowed after readonly", () => {
  const owner = new RichEditingSession("<P>abc</P>", options);
  apply(owner, { type: "select", selection: { anchor: 3, focus: 1 } });
  const original = owner.snapshot().document;
  apply(owner, { type: "preedit", text: "👩🏽‍💻", start: 7, length: 0 });
  expect(() => apply(owner, { type: "undo" })).toThrow("composition must finish");
  expect(() => apply(owner, { type: "commit-composition" }, true)).toThrow("read only");
  const canceled = apply(owner, { type: "cancel-composition" }, true);
  expect(canceled.document).toBe(original);
  expect(canceled.presentation).toBe(original.current);
  expect(canceled.state.text).toBe("abc\n");
  expect(canceled.state.selection).toEqual({ anchor: 3, focus: 1 });
  expect(canceled.state.composing).toBeNull();
  expect(canceled.documentChanged).toBe(false);
  expect(canceled.document.undo).toHaveLength(0);
});

test("composition span tracks inserted text rather than a table's closing boundary", () => {
  const owner = new RichEditingSession("<table><tr><td>A</td><td>B</td></tr></table>", options);
  apply(owner, { type: "select", selection: { anchor: 4, focus: 4 } });
  const preview = apply(owner, { type: "preedit", text: "X", start: 1, length: 0 });
  expect(preview.state.text).toBe("A\nB\nX\n");
  expect(preview.state.composing).toEqual({ start: 4, end: 5 });
  expect(preview.state.selection).toEqual({ anchor: 5, focus: 5 });
  expect(preview.document.current.html).not.toContain("X");
});

test("malformed or late composition input cannot partially publish or commit", () => {
  const owner = new RichEditingSession("ab", options);
  const before = owner.snapshot();
  expect(() => apply(owner, { type: "preedit", text: "x", start: 2, length: 0 })).toThrow(
    "outside provisional text",
  );
  expect(owner.snapshot()).toEqual(before);
  apply(owner, { type: "preedit", text: "x", start: 1, length: 0 });
  expect(() =>
    owner.apply({
      session: before.session,
      baseRevision: before.state.revision,
      command: { type: "commit-composition" },
    }),
  ).toThrow("stale base revision");
  expect(owner.snapshot().document).toBe(before.document);
  owner.dispose();
  expect(owner.snapshot().state.composing).toBeNull();
  expect(owner.snapshot().state.text).toBe("ab");
  expect(owner.snapshot().presentation).toBe(before.document.current);
  expect(() => apply(owner, { type: "commit-composition" })).toThrow("inactive mounted session");
  expect(owner.snapshot().document).toBe(before.document);
});

test("unversioned input rejects positional commands and cannot revive a disposed session", () => {
  const owner = new RichEditingSession("abc", options);
  const before = owner.snapshot();
  expect(() =>
    owner.input({ type: "select", selection: { anchor: 1, focus: 1 } } as never),
  ).toThrow("revision-bound request");
  expect(owner.snapshot()).toEqual(before);
  owner.dispose();
  expect(() => owner.input({ type: "insert-text", text: "late" })).toThrow(
    "inactive mounted session",
  );
});

test("host structural selection is revision-bound and preserves direction", () => {
  const owner = new RichEditingSession("<p><b>abc</b>d</p>", options);
  const selected = apply(owner, {
    type: "select-tree",
    selection: { anchor: { path: [0, 1], offset: 1 }, focus: { path: [0, 0, 0], offset: 1 } },
  });
  expect(selected.state.selection).toEqual({ anchor: 4, focus: 1 });
  const request = {
    session: selected.session,
    baseRevision: selected.state.revision,
    command: {
      type: "select-tree",
      selection: {
        anchor: { path: [0, 0, 0], offset: 0 },
        focus: { path: [0, 0, 0], offset: 2 },
      },
    } as const,
  };
  owner.input({ type: "insert-text", text: "X" });
  expect(() => owner.apply(request)).toThrow("stale base revision");
  // Chromium typing retains the first selected run, unlike Range.insertNode.
  expect(owner.snapshot().document.current.html).toBe("<p><b>aX</b></p>");
  const before = owner.snapshot();
  expect(() =>
    apply(owner, {
      type: "select-tree",
      selection: {
        anchor: { path: [99], offset: 0 },
        focus: { path: [], offset: 0 },
      },
    }),
  ).toThrow("path is invalid");
  expect(owner.snapshot()).toEqual(before);
});

test("caret font commands leave source and history untouched until typing", () => {
  const owner = new RichEditingSession("<P><B>ab</B></P>", options);
  apply(owner, { type: "select", selection: { anchor: 1, focus: 1 } });
  const before = owner.snapshot();
  const pending = apply(owner, { type: "typing-font", mark: "bold", enabled: false });
  expect(pending.document).toBe(before.document);
  expect(pending.documentChanged).toBe(false);
  expect(pending.state.revision).toBe(before.state.revision + 1);
  expect(pending.typingFont).toEqual({ bold: false });
  apply(owner, { type: "typing-font", mark: "italic", enabled: true });
  const typed = owner.input({ type: "insert-text", text: "X" });
  expect(typed.state.text).toBe("aXb\n");
  expect(typed.document.undo.map((entry) => entry.label)).toEqual(["Typing"]);
  expect(richFontRuns(typed.document.current.root).map((run) => [run.weight, run.style])).toEqual([
    [700, "normal"],
    [400, "italic"],
    [700, "normal"],
  ]);
  expect(typed.state.selection).toEqual({ anchor: 2, focus: 2 });
  expect(owner.input({ type: "undo" }).document.current.source).toBe("<P><B>ab</B></P>");
  expect(owner.snapshot().typingFont).toEqual({});
  expect(owner.input({ type: "redo" }).document.current.html).toBe(typed.document.current.html);
});
test("composition applies pending font provisionally and commits once", () => {
  const owner = new RichEditingSession("<p>x</p>", options);
  apply(owner, { type: "typing-font", mark: "bold", enabled: true });
  const before = owner.snapshot().document;
  const preedit = owner.input({ type: "preedit", text: "候", start: 0, length: 1 });
  expect(preedit.document).toBe(before);
  expect(richFontRuns(preedit.presentation.root)[0].weight).toBe(700);
  expect(preedit.state.composing).toEqual({ start: 0, end: 1 });
  owner.input({ type: "cancel-composition" });
  expect(owner.snapshot().document).toBe(before);
  expect(owner.snapshot().typingFont).toEqual({ bold: true });
  owner.input({ type: "preedit", text: "候補", start: 2, length: 0 });
  const committed = owner.input({ type: "commit-composition", text: "確定" });
  expect(committed.document.undo.map((entry) => entry.label)).toEqual(["Composition"]);
  expect(committed.state.text).toBe("確定x\n");
  expect(richFontRuns(committed.document.current.root)[0].weight).toBe(700);
  expect(owner.input({ type: "undo" }).document).toMatchObject({ current: before.current });
});
test("moving the caret clears overrides and rejected commands publish no state", () => {
  const owner = new RichEditingSession("abc", options);
  apply(owner, { type: "typing-font", mark: "italic", enabled: true });
  const before = owner.snapshot();
  expect(() => apply(owner, { type: "typing-font", mark: "bold", enabled: true }, true)).toThrow(
    "read only",
  );
  expect(owner.snapshot().typingFont).toBe(before.typingFont);
  apply(owner, { type: "select", selection: { anchor: 1, focus: 2 } });
  expect(owner.snapshot().typingFont).toEqual({});
  expect(() => apply(owner, { type: "typing-font", mark: "bold", enabled: true })).toThrow(
    "collapsed",
  );
});
test("empty composition with pending font adds no style-only document edit", () => {
  const owner = new RichEditingSession("<P>x</P>", options);
  apply(owner, { type: "typing-font", mark: "bold", enabled: true });
  owner.input({ type: "preedit", text: "", start: 0, length: 0 });
  const result = owner.input({ type: "commit-composition" });
  expect(result.document.current.source).toBe("<P>x</P>");
  expect(result.document.undo).toHaveLength(0);
});

test("caret toggles use inherited font context then pending overrides", () => {
  for (const [html, mark, expected] of [
    ["<b>ab</b>", "bold", false],
    ['<span style="font-weight:550">ab</span>', "bold", true],
    ['<span style="font-weight:600">ab</span>', "bold", false],
    ['<span style="font-style:oblique">ab</span>', "italic", false],
  ] as const) {
    const owner = new RichEditingSession(html, options);
    apply(owner, { type: "select", selection: { anchor: 1, focus: 1 } });
    expect(apply(owner, { type: "typing-font", mark }).typingFont[mark]).toBe(expected);
    expect(apply(owner, { type: "typing-font", mark }).typingFont[mark]).toBe(!expected);
    expect(owner.snapshot().document.current.source).toBe(html);
    expect(owner.snapshot().document.undo).toHaveLength(0);
  }
});
test("caret toggles honor exact empty wrappers and reject unresolved context atomically", () => {
  const owner = new RichEditingSession("<p><b></b><i></i></p>", options);
  const point = { path: [0, 0], offset: 0 };
  apply(owner, { type: "select-tree", selection: { anchor: point, focus: point } });
  expect(apply(owner, { type: "typing-font", mark: "bold" }).typingFont.bold).toBe(false);
  const unknown = new RichEditingSession(
    '<span style="font-weight:var(--weight)">ab</span>',
    options,
  );
  apply(unknown, { type: "select", selection: { anchor: 1, focus: 1 } });
  const before = unknown.snapshot();
  expect(() => apply(unknown, { type: "typing-font", mark: "bold" })).toThrow(
    "resolved font context",
  );
  expect(unknown.snapshot().sequence).toBe(before.sequence);
  expect(unknown.snapshot().document).toBe(before.document);
  expect(apply(unknown, { type: "typing-font", mark: "bold", enabled: true }).typingFont.bold).toBe(
    true,
  );
  expect(apply(unknown, { type: "typing-font", mark: "bold" }).typingFont.bold).toBe(false);
});

test("shared font intention selects caret or range behavior at the latest input state", () => {
  const owner = new RichEditingSession("ab", options);
  owner.input({ type: "format-font", mark: "bold" });
  expect(owner.snapshot().document.undo).toHaveLength(0);
  const typed = owner.input({ type: "insert-text", text: "X" });
  expect(richFontRuns(typed.document.current.root)[0].weight).toBe(700);
  apply(owner, { type: "select", selection: { anchor: 3, focus: 0 } });
  const formatted = owner.input({ type: "format-font", mark: "bold" });
  expect(richFontRuns(formatted.document.current.root).every((run) => run.weight === 400)).toBe(
    true,
  );
  expect(formatted.document.undo.map((entry) => entry.label)).toEqual(["Typing", "Bold"]);
  expect(formatted.state.selection).toEqual({ anchor: 3, focus: 0 });
  expect(owner.input({ type: "undo" }).document.current.html).toBe(typed.document.current.html);
});
test("mixed range font toggles follow the first selected run in either direction", () => {
  for (const selection of [
    { anchor: 0, focus: 4 },
    { anchor: 4, focus: 0 },
  ]) {
    for (const [html, expected] of [
      ["<b>ab</b>cd", 400],
      ["ab<b>cd</b>", 700],
    ] as const) {
      const owner = new RichEditingSession(html, options);
      apply(owner, { type: "select", selection });
      const formatted = owner.input({ type: "format-font", mark: "bold" });
      expect(
        richFontRuns(formatted.document.current.root).every((run) => run.weight === expected),
      ).toBe(true);
      expect(formatted.state.selection).toEqual(selection);
      expect(formatted.document.undo).toHaveLength(1);
      expect(owner.input({ type: "undo" }).document.current.source).toBe(html);
    }
  }
});

test("fragment reads neither publish a new sequence nor observe provisional composition", () => {
  const owner = new RichEditingSession("abc", options);
  apply(owner, { type: "select", selection: { anchor: 0, focus: 2 } });
  const before = owner.snapshot();
  const query = apply(owner, { type: "read-selection-fragment" }, true);
  expect(query.sequence).toBe(before.sequence);
  expect(query.document).toBe(before.document);
  expect(query.selectionFragment?.offsetText).toBe("ab");
  owner.input({ type: "preedit", text: "候", start: 1, length: 0 });
  expect(() => apply(owner, { type: "read-selection-fragment" })).toThrow(
    "composition must finish",
  );
  owner.input({ type: "cancel-composition" });
  expect(apply(owner, { type: "read-selection-fragment" }).selectionFragment?.offsetText).toBe(
    "ab",
  );
});

test("remote documents establish a sanitized baseline without inheriting local undo", () => {
  const owner = new RichEditingSession("<p>abcdef</p>", options);
  apply(owner, { type: "insert-text", text: "local" });
  apply(owner, { type: "select", selection: { anchor: 6, focus: 1 } });
  const received = apply(
    owner,
    {
      type: "receive-document",
      source: "<P>xy<script>bad()</script></P>",
    },
    true,
  );
  expect(received.document.current.html).toBe("<p>xy</p>");
  expect(received.document.current.source).toBe("<P>xy<script>bad()</script></P>");
  // Its text is gone: the caret is at the end of what is there, inside the paragraph.
  expect(received.state.selection).toEqual({ anchor: 2, focus: 1 });
  expect(received.document.undo).toEqual([]);
  expect(received.document.redo).toEqual([]);
  expect(apply(owner, { type: "undo" }).document.current).toBe(received.document.current);
});

test("what others change leaves the caret at its text and what is typed next in its format", () => {
  const owner = new RichEditingSession("<p>One: mine</p><p>Two: </p>", options);
  apply(owner, { type: "select", selection: { anchor: 9, focus: 9 } });
  apply(owner, { type: "typing-font", mark: "bold", enabled: true });
  const received = apply(owner, {
    type: "receive-document",
    source: "<p>Above</p><p>One: mine</p><p>Two: theirs</p>",
  });
  expect(received.state.selection).toEqual({ anchor: 15, focus: 15 });
  expect(received.typingFont).toEqual({ bold: true });
  const typed = owner.input({ type: "insert-text", text: "X" });
  expect(typed.state.text).toBe("Above\nOne: mineX\nTwo: theirs\n");
  const run = richFontRuns(typed.document.current.root).find(({ weight }) => weight === 700);
  expect(run).toBeDefined();

  // A selection stays on its words, in its direction.
  apply(owner, { type: "select", selection: { anchor: 15, focus: 11 } });
  const again = apply(owner, {
    type: "receive-tree",
    root: parseRichHtml("<p>One: mineX</p><p>Two: theirs</p>", options.policy).root,
  });
  expect(again.state.selection).toEqual({ anchor: 9, focus: 5 });
});

test("letters typed between the changes of others go on in one SPAN", () => {
  const owner = new RichEditingSession("<p>One: </p><p>Two: </p>", options);
  apply(owner, { type: "select", selection: { anchor: 5, focus: 5 } });
  apply(owner, { type: "typing-font", mark: "bold", enabled: true });
  for (const [index, letter] of "mine".split("").entries()) {
    const { html } = apply(owner, { type: "insert-text", text: letter }).document.current;
    apply(owner, {
      type: "receive-document",
      source: html.replace("Two: ", `Two: ${String(index)}`),
    });
  }
  const { html } = owner.snapshot().document.current;
  expect(html).toContain("mine</span></p>");
  expect(html.split("<span")).toHaveLength(2);
  expect(html).toContain("Two: 3210");
});

test("equivalent remote markup preserves source, exact selection and history", () => {
  const owner = new RichEditingSession("<P>abc</P>", options);
  apply(owner, { type: "insert-text", text: "X" });
  const before = owner.snapshot();
  const received = apply(owner, { type: "receive-document", source: before.document.current.html });
  expect(received.document).toBe(before.document);
  expect(received.sequence).toBe(before.sequence);
});

test("remote tree admission preserves equivalent history and resets it on a real change", () => {
  const owner = new RichEditingSession("<p>abc</p>", options);
  apply(owner, { type: "insert-text", text: "X" });
  const before = owner.snapshot();
  const same = apply(owner, { type: "receive-tree", root: before.document.current.root }, true);
  expect(same.document).toBe(before.document);
  expect(same.sequence).toBe(before.sequence);

  const remote = parseRichHtml("<p>Remote <strong>tree</strong></p>", options.policy);
  const received = apply(owner, { type: "receive-tree", root: remote.root }, true);
  expect(received.document.current.root).toEqual(remote.root);
  expect(received.document.current.html).toBe(remote.html);
  expect(received.document.undo).toEqual([]);
  expect(received.document.redo).toEqual([]);
  expect(apply(owner, { type: "undo" }).document.current).toBe(received.document.current);
});

test("explicit structural revision adopts a different tree with equal HTML", () => {
  const owner = new RichEditingSession("", options);
  // The same text in two nodes, as before and after a removed line break.
  const { root } = parseRichHtml("<p>a<br>b</p>", options.policy);
  const paragraph = requiredFixtureValue(root.childNodes[0], "paragraph");
  apply(owner, {
    type: "load-tree",
    root: {
      ...root,
      childNodes: [
        { ...paragraph, childNodes: paragraph.childNodes.filter((node) => node.nodeType === 3) },
      ],
    },
  });
  apply(owner, { type: "select", selection: { anchor: 0, focus: 0 } });
  apply(owner, { type: "insert-text", text: "X" });
  apply(owner, { type: "select", selection: { anchor: 2, focus: 1 } });
  const before = owner.snapshot();
  expect(before.document.undo).toHaveLength(1);
  const joined = parseRichHtml(before.document.current.html, options.policy).root;
  expect(joined).not.toEqual(before.document.current.root);
  expect(apply(owner, { type: "receive-tree", root: joined }, true).document).toBe(before.document);

  const received = apply(
    owner,
    { type: "receive-tree", root: joined, adoptEquivalentStructure: true },
    true,
  );
  expect(received.document.current.html).toBe(before.document.current.html);
  expect(received.document.current.root).toEqual(joined);
  expect(received.document.current.selection).toEqual({ anchor: 2, focus: 1 });
  expect(received.document.undo).toEqual([]);
  expect(received.document.redo).toEqual([]);
  expect(apply(owner, { type: "undo" }).document.current).toBe(received.document.current);

  const beforeEqual = owner.snapshot();
  const equal = apply(
    owner,
    { type: "receive-tree", root: structuredClone(joined), adoptEquivalentStructure: true },
    true,
  );
  expect(equal.document).toBe(received.document);
  expect(equal.sequence).toBe(beforeEqual.sequence);
});

test("remote snapshots cannot bypass stale revisions or active composition", () => {
  const owner = new RichEditingSession("abc", options);
  const before = owner.snapshot();
  apply(owner, { type: "insert-text", text: "X" });
  expect(() =>
    owner.apply({
      session: before.session,
      baseRevision: before.state.revision,
      command: { type: "receive-document", source: "remote" },
    }),
  ).toThrow("stale base revision");
  apply(owner, { type: "preedit", text: "候", start: 0, length: 1 });
  const composing = owner.snapshot();
  expect(() => apply(owner, { type: "receive-document", source: "remote" })).toThrow(
    "composition must finish",
  );
  expect(owner.snapshot().document).toBe(composing.document);
  expect(owner.snapshot().state).toEqual(composing.state);
});

test("remote admission failure retains the original error and current document", () => {
  const failure = { kind: "remote URL policy failed" };
  const owner = new RichEditingSession("abc", {
    policy: {
      ...options.policy,
      allowUrl: () => {
        // Preserve the deliberate non-Error sentinel identity asserted by this failure oracle.
        // oxlint-disable-next-line typescript/only-throw-error
        throw failure;
      },
    },
  });
  const before = owner.snapshot();
  let caught: unknown;
  try {
    apply(owner, { type: "receive-document", source: '<a href="https://example.com">remote</a>' });
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(failure);
  expect(owner.snapshot().document).toBe(before.document);
  expect(owner.snapshot().sequence).toBe(before.sequence);
});

test("typing and composition over the entire document retain the first inline context", () => {
  for (const source of ["<p><b>abc</b></p>", "<p><b>abc</b></p><p>def</p>"]) {
    for (const composition of [false, true]) {
      const owner = new RichEditingSession(source, options);
      const root = owner.snapshot().document.current.root;
      apply(owner, {
        type: "select-tree",
        selection: {
          anchor: { path: [], offset: 0 },
          focus: { path: [], offset: root.childNodes.length },
        },
      });
      if (composition) apply(owner, { type: "preedit", text: "仮", start: 1, length: 0 });
      const result = apply(
        owner,
        composition
          ? { type: "commit-composition", text: "X" }
          : { type: "insert-text", text: "X" },
      );
      expect(result.document.current.html).toBe("<p><b>X</b></p>");
      expect(result.document.undo).toHaveLength(1);
      expect(apply(owner, { type: "undo" }).document.current.source).toBe(source);
      owner.dispose();
    }
  }
});

test("initial empty paragraph caret keeps typing and composition inside its authored context", () => {
  for (const [source, expected] of [
    ["<P></P>", "<p>X</p>"],
    ["<p><b></b></p>", "<p><b>X</b></p>"],
    ["<p></p><p>next</p>", "<p>X</p><p>next</p>"],
    ["<p><!--note--></p><p>next</p>", "<p>X</p><p>next</p>"],
  ]) {
    for (const composition of [false, true]) {
      const owner = new RichEditingSession(source, options);
      expect(owner.snapshot().document.current.source).toBe(source);
      expect(owner.snapshot().document.current.treeSelection).toBeDefined();
      if (composition) apply(owner, { type: "preedit", text: "仮", start: 1, length: 0 });
      const result = apply(
        owner,
        composition
          ? { type: "commit-composition", text: "X" }
          : { type: "insert-text", text: "X" },
      );
      expect(result.document.current.html).toBe(expected);
      expect(result.document.undo).toHaveLength(1);
      expect(apply(owner, { type: "undo" }).document.current.source).toBe(source);
      owner.dispose();
    }
  }
});

test("receiving an empty document clamps to its editable boundary without retaining an old path", () => {
  const owner = new RichEditingSession("abc", options);
  apply(owner, { type: "select", selection: { anchor: 3, focus: 3 } });
  const received = apply(owner, { type: "receive-document", source: "<p><b></b></p>" });
  expect(received.document.current.treeSelection).toEqual({
    anchor: { path: [0, 0], offset: 0 },
    focus: { path: [0, 0], offset: 0 },
  });
  const caret = requiredFixtureValue(
    received.document.current.treeSelection,
    "receiving an empty document clamps to its editable boundary without retaining an old path requires received.document.current.treeSelection",
  ).focus;
  expect(Object.isFrozen(caret)).toBe(true);
  expect(Object.isFrozen(caret.path)).toBe(true);
  expect(owner.input({ type: "insert-text", text: "X" }).document.current.html).toBe(
    "<p><b>X</b></p>",
  );
  expect(owner.input({ type: "undo" }).document.current.source).toBe("<p><b></b></p>");
  owner.dispose();
});

test("explicit load adopts equivalent source bytes and resets selection and history", () => {
  const owner = new RichEditingSession("<p>abc</p>", options);
  apply(owner, { type: "insert-text", text: "X" });
  const before = owner.snapshot();
  const source = "<P >Xabc</P>";
  const loaded = apply(owner, { type: "load-document", source });
  expect(loaded.document.current.source).toBe(source);
  expect(loaded.document.current.html).toBe(before.document.current.html);
  expect(loaded.document.undo).toEqual([]);
  expect(loaded.document.redo).toEqual([]);
  expect(loaded.state.selection).toEqual({ anchor: 0, focus: 0 });
  expect(loaded.state.revision).toBeGreaterThan(before.state.revision);
  expect(apply(owner, { type: "undo" }).document.current.source).toBe(source);
});

test("direct tree load preserves structural nodes and establishes an HTML baseline", () => {
  const owner = new RichEditingSession("<p>old</p>", options);
  apply(owner, { type: "insert-text", text: "X" });
  const parsed = parseRichHtml(
    '<p>New <strong>text</strong></p><svg viewBox="0 0 2 2"><circle cx="1" cy="1" r="1"></circle></svg>',
    options.policy,
  );
  const loaded = apply(owner, { type: "load-tree", root: parsed.root }, true);
  expect(loaded.document.current.root).toEqual(parsed.root);
  expect(loaded.document.current.source).toBe(parsed.html);
  expect(loaded.document.current.html).toBe(parsed.html);
  expect(loaded.document.undo).toEqual([]);
  expect(loaded.state.selection).toEqual({ anchor: 0, focus: 0 });
  expect(apply(owner, { type: "undo" }).document.current.root).toEqual(parsed.root);
});

test("direct tree load reapplies policy without HTML parser repair", () => {
  const owner = new RichEditingSession("<p>old</p>", options);
  const permissive = { ...options.policy, dropTags: [] };
  const source = parseRichHtml("<script>bad()</script><p>okay</p>", permissive).root;
  const loaded = apply(owner, { type: "load-tree", root: source });
  expect(loaded.document.current.html).toBe("<p>okay</p>");
  expect(loaded.document.current.root.childNodes).toHaveLength(1);
  const table = parseRichHtml(
    "<table><tbody><tr><td>cell</td></tr></tbody></table>",
    options.policy,
  ).root;
  const element = table.childNodes[0];
  const structural: RichTextTreeNode = {
    ...table,
    childNodes: [
      {
        ...element,
        childNodes: [
          { nodeType: 3, namespace: null, attributes: {}, childNodes: [], data: "loose" },
          ...element.childNodes,
        ],
      },
    ],
  };
  const direct = apply(owner, { type: "load-tree", root: structural });
  expect(direct.document.current.root.childNodes[0].childNodes[0].data).toBe("loose");
  expect(parseRichHtml(direct.document.current.html, options.policy).root).not.toEqual(
    direct.document.current.root,
  );
});

test("failed direct tree admission leaves the presented document intact", () => {
  const owner = new RichEditingSession("<p>safe</p>", options);
  const before = owner.snapshot();
  const invalid = {
    ...before.document.current.root,
    childNodes: [
      {
        nodeType: 1,
        tagName: "bad name",
        namespace: "http://www.w3.org/1999/xhtml",
        attributes: {},
        childNodes: [],
      },
    ],
  };
  expect(() => apply(owner, { type: "load-tree", root: invalid })).toThrow(
    "Invalid rich HTML element name",
  );
  expect(owner.snapshot().document).toBe(before.document);
  expect(() => apply(owner, { type: "receive-tree", root: invalid }, true)).toThrow(
    "Invalid rich HTML element name",
  );
  expect(owner.snapshot().document).toBe(before.document);
});

test("batch replacement uses original offsets and one exact undo baseline", () => {
  const source = "<P><b>cat</b> cat cat</P>";
  const owner = new RichEditingSession(source, options);
  const before = owner.snapshot();
  const changed = apply(owner, {
    type: "replace-ranges",
    ranges: [
      { from: 8, to: 11 },
      { from: 0, to: 3 },
      { from: 4, to: 7 },
    ],
    text: "elephant",
  });
  expect(changed.document.current.html).toBe("<p><b>elephant</b> elephant elephant</p>");
  expect(changed.document.undo).toHaveLength(1);
  expect(changed.document.revision).toBe(before.document.revision + 1);
  expect(apply(owner, { type: "undo" }).document.current.source).toBe(source);
  expect(apply(owner, { type: "redo" }).document.current.html).toBe(changed.document.current.html);
});

test("invalid replacement batches and stale requests cannot partially change a document", () => {
  const owner = new RichEditingSession("<p>abc abc</p>", options);
  const initial = owner.snapshot();
  for (const ranges of [
    [
      { from: 0, to: 3 },
      { from: 2, to: 5 },
    ],
    [
      { from: 0, to: 3 },
      { from: 99, to: 100 },
    ],
    [
      { from: 1, to: 1 },
      { from: 1, to: 1 },
    ],
  ]) {
    expect(() => apply(owner, { type: "replace-ranges", ranges, text: "X" })).toThrow();
    expect(owner.snapshot().document).toBe(initial.document);
  }
  apply(owner, { type: "insert-text", text: "Y" });
  const current = owner.snapshot();
  expect(() =>
    owner.apply({
      session: initial.session,
      baseRevision: initial.state.revision,
      command: { type: "replace-ranges", ranges: [{ from: 0, to: 3 }], text: "X" },
    }),
  ).toThrow("stale base revision");
  expect(owner.snapshot().document).toBe(current.document);
});

test("inline insertion sanitizes before adding caret boundaries and is one undo transaction", () => {
  const source = "<P>ab</P>";
  const owner = new RichEditingSession(source, options);
  const inserted = apply(owner, {
    type: "insert-inline",
    range: { from: 1, to: 1 },
    html: '<svg class="fancytext" onclick="bad()"><text>Art</text><script>bad()</script></svg>',
  });
  expect(inserted.document.current.html).toBe(
    '<p>a\u200b<svg class="fancytext"><text>Art</text></svg>\u200bb</p>',
  );
  expect(inserted.document.undo.length).toBe(1);
  expect(apply(owner, { type: "undo" }).document.current.source).toBe(source);
  apply(owner, { type: "redo" });
  const typed = owner.input({ type: "insert-text", text: "X" });
  expect(typed.document.current.html).toContain("</svg>\u200bXb</p>");
});

test("inline insertion pads only its objects with caret boundaries", () => {
  const owner = new RichEditingSession("<P>ab</P>", options);
  const inserted = apply(owner, {
    type: "insert-inline",
    range: { from: 1, to: 1 },
    html: '<svg class="fancytext"><text>Art</text></svg> <a href="#notes">notes.txt</a>',
  });
  expect(inserted.document.current.html).toBe(
    '<p>a\u200b<svg class="fancytext"><text>Art</text></svg>\u200b <a href="#notes">notes.txt</a>b</p>',
  );
  expect(inserted.document.undo.length).toBe(1);
});

test("sanitized-empty inline insertion preserves source, selection and history", () => {
  const owner = new RichEditingSession("<P>abc</P>", options);
  apply(owner, { type: "select", selection: { anchor: 0, focus: 2 } });
  const before = owner.snapshot();
  const ignored = apply(owner, { type: "insert-inline", html: "<script>bad()</script>" });
  expect(ignored.document).toBe(before.document);
  expect(ignored.state.selection).toEqual(before.state.selection);
  expect(() => apply(owner, { type: "insert-inline", html: "x" }, true)).toThrow("read only");
});

test("a pasted table splits the paragraph at the caret instead of landing inside it", () => {
  const table = "<table><tbody><tr><td>a</td><td>b</td></tr></tbody></table>";
  const paste = (source: string, at: number, html: string) => {
    const owner = new RichEditingSession(source, options);
    apply(owner, { type: "select", selection: { anchor: at, focus: at } });
    return apply(owner, { type: "paste", content: { type: "html", html } });
  };
  // In the middle: the paragraph's two halves around the table; the caret at
  // the start of the second half.
  const middle = paste("<p>Start here.</p>", 5, table);
  expect(middle.document.current.html).toBe(`<p>Start</p>${table}<p> here.</p>`);
  const caret = middle.state.selection.focus;
  expect(middle.state.text.slice(caret)).toStartWith(" here.");
  // At the start: no empty paragraph before the table.
  expect(paste("<p>Start here.</p>", 0, table).document.current.html).toBe(
    `${table}<p>Start here.</p>`,
  );
  // Inside an inline element: it splits too.
  expect(paste("<p><b>Start here.</b></p>", 5, table).document.current.html).toBe(
    `<p><b>Start</b></p>${table}<p><b> here.</b></p>`,
  );
  // Text around the pasted block becomes paragraphs of its own.
  expect(paste("<p>Start here.</p>", 5, `one${table}two`).document.current.html).toBe(
    `<p>Start</p><p>one</p>${table}<p>two</p><p> here.</p>`,
  );
  // Inline content still lands inline.
  expect(paste("<p>Start here.</p>", 5, "<b>bold</b>").document.current.html).toBe(
    "<p>Start<b>bold</b> here.</p>",
  );
  // A list item holds blocks: the table goes inside it.
  expect(paste("<ul><li>Item</li></ul>", 2, table).document.current.html).toBe(
    `<ul><li>It${table}em</li></ul>`,
  );
});

// A Paste command (menu row, palette) names the range it read; the paste key
// pastes at the selection. Both are the session's `paste`, so foreign HTML is
// said in the document's vocabulary and blocks split the same way. The
// command used to `replace` the range with the raw HTML, which skipped both.
test("a Paste command with a range pastes exactly as the paste key does", () => {
  const foreign =
    '<article class="post"><p class="lede" style="font-size:18px;letter-spacing:.02em">A <mark>marked</mark> <ins>new</ins> word</p><dl><dt>Term</dt><dd>Def</dd></dl></article>';
  const paste = (range: { from: number; to: number } | undefined, at: number, to = at) => {
    const owner = new RichEditingSession("<p>Start here.</p>", options);
    apply(owner, { type: "select", selection: { anchor: at, focus: to } });
    return apply(owner, {
      type: "paste",
      content: { type: "html", html: foreign },
      ...(range ? { range } : {}),
    });
  };
  for (const [from, to] of [
    [5, 5],
    [0, 5],
  ] as const) {
    const key = paste(undefined, from, to);
    const command = paste({ from, to }, from, to);
    expect(command.document.current.html).toBe(key.document.current.html);
    expect(command.state.selection).toEqual(key.state.selection);
    // The vocabulary step ran: no foreign tags or classes are left.
    expect(command.document.current.html).not.toMatch(/<(article|mark|ins|dl)\b|class=/);
  }
  // A range other than the selection lands there.
  const elsewhere = paste({ from: 0, to: 5 }, 11, 11);
  expect(elsewhere.document.current.html).toBe(paste(undefined, 0, 5).document.current.html);
});

test("typed letters go into the text the caret is in", () => {
  const owner = new RichEditingSession("<p>ab<b>cd</b></p>", options);
  const paragraph = () =>
    requiredFixtureValue(owner.snapshot().document.current.root.childNodes[0], "paragraph");
  const texts = () =>
    paragraph().childNodes.map((node) => node.data ?? node.childNodes.map((child) => child.data));
  apply(owner, { type: "select", selection: { anchor: 1, focus: 1 } });
  for (const text of ["x", "👩🏽‍💻", "y"]) owner.input({ type: "insert-text", text });
  expect(texts()).toEqual(["ax👩🏽‍💻yb", ["cd"]]);
  const end = 3 + "👩🏽‍💻".length;
  const point = { path: [0, 0], offset: end };
  const typed = owner.snapshot().document;
  expect(typed.current.selection).toEqual({ anchor: end, focus: end });
  expect(typed.current.treeSelection).toEqual({ anchor: point, focus: point });
  expect(typed.undo.map((entry) => entry.label)).toEqual(["Typing"]);

  // Between two looks the text before the caret takes the letter.
  apply(owner, { type: "select", selection: { anchor: end + 1, focus: end + 1 } });
  owner.input({ type: "insert-text", text: "z" });
  expect(texts()).toEqual(["ax👩🏽‍💻ybz", ["cd"]]);
  owner.input({ type: "undo" });
  owner.input({ type: "undo" });
  expect(texts()).toEqual(["ab", ["cd"]]);
  expect(owner.input({ type: "redo" }).document.current.html).toBe("<p>ax👩🏽‍💻yb<b>cd</b></p>");

  // Typing over a selection inside one text leaves one text.
  apply(owner, { type: "select", selection: { anchor: 2, focus: end } });
  owner.input({ type: "insert-text", text: "-" });
  expect(texts()).toEqual(["ax-b", ["cd"]]);
  expect(owner.snapshot().state.selection).toEqual({ anchor: 3, focus: 3 });
});

test("letters typed in one go are one undo step", () => {
  let now = 0;
  const owner = new RichEditingSession("<p>ab</p>", options, () => now);
  const type = (text: string, pause = 100) => {
    now += pause;
    return owner.input({ type: "insert-text", text }).document;
  };
  const html = () => owner.snapshot().document.current.html;
  const steps = () => owner.snapshot().document.undo.map((entry) => entry.label);
  apply(owner, { type: "select", selection: { anchor: 1, focus: 1 } });
  // Slow typing is one go too: the pause counts from the letter before.
  for (const letter of "hello") type(letter, 400);
  apply(owner, { type: "read" });
  type("!");
  expect(steps()).toEqual(["Typing"]);

  // A pause, another place and another kind of change each begin a new one.
  type("x", 600);
  expect(steps()).toHaveLength(2);
  apply(owner, { type: "select", selection: { anchor: 0, focus: 0 } });
  type("y");
  expect(steps()).toHaveLength(3);
  owner.input({ type: "delete", direction: -1 });
  type("z");
  type("w");
  expect(steps()).toEqual(["Typing", "Typing", "Typing", "Delete", "Typing"]);
  expect(html()).toBe("<p>zwahello!xb</p>");

  owner.input({ type: "undo" });
  expect(html()).toBe("<p>ahello!xb</p>");
  // A letter after Undo is a step of its own.
  type("v");
  expect(steps()).toHaveLength(5);
  for (let step = 0; step < 4; step++) owner.input({ type: "undo" });
  expect(html()).toBe("<p>ahello!b</p>");
  owner.input({ type: "undo" });
  expect(owner.snapshot().document.current.source).toBe("<p>ab</p>");
  expect(owner.snapshot().state.selection).toEqual({ anchor: 1, focus: 1 });
  expect(owner.input({ type: "redo" }).document.current.html).toBe("<p>ahello!b</p>");
});

test("letters typed in one go stay in their step when others change the text meanwhile", () => {
  let now = 0;
  const owner = new RichEditingSession("<p>ab</p><p>cd</p>", options, () => now);
  const type = (text: string, pause = 100) => {
    now += pause;
    return owner.input({ type: "insert-text", text });
  };
  const others = (text: string) => {
    now += 100;
    const edit = { type: "text", path: [1, 0], from: 0, to: 0, text } as const;
    return apply(owner, { type: "receive-change", at: owner.snapshot().at, edits: [edit] });
  };
  expect(owner.snapshot().step).toBeNull();
  apply(owner, { type: "select", selection: { anchor: 1, focus: 1 } });
  const { step } = type("x");
  expect(step).toEqual({ id: expect.any(Number), label: "Typing" });
  // The history starts again, and the step is still known.
  const changed = others("1");
  expect(changed.document.undo).toEqual([]);
  expect(changed.step).toEqual(step);
  expect(type("y").step).toEqual(step);
  expect(type("z").step).toEqual(step);
  others("2");
  others("3");
  expect(type("w").step).toEqual(step);
  expect(owner.snapshot().document.undo).toHaveLength(1);
  // Undo goes back to where the history starts, with what the others wrote.
  expect(owner.input({ type: "undo" }).document.current.html).toBe("<p>axyzb</p><p>321cd</p>");

  // A whole page from others is no other case; a pause and another place are.
  const next = type("k").step;
  expect(next?.id).not.toBe(step?.id);
  apply(owner, {
    type: "receive-document",
    source: owner.snapshot().document.current.html.replace("321", ""),
  });
  expect(type("l").step).toEqual(next);
  others("4");
  const later = type("m", 600).step;
  expect(later?.id).not.toBe(next?.id);
  others("5");
  apply(owner, { type: "select", selection: { anchor: 0, focus: 0 } });
  expect(type("n").step?.id).not.toBe(later?.id);
  // An Undo that is done elsewhere ends the step, and names it.
  const last = type("p").step;
  const ended = owner.input({ type: "end-step" });
  expect(ended.step).toEqual(last);
  expect(ended.documentChanged).toBe(false);
  expect(ended.state.revision).toBe(owner.snapshot().state.revision);
  expect(type("q").step?.id).toBeGreaterThan(last?.id ?? Infinity);
  expect(() => owner.input({ type: "end-step" }, true)).toThrow("read only");
  // Another document has none.
  expect(apply(owner, { type: "load-document", source: "<p>new</p>" }).step).toBeNull();
});

test("a composition inside a text marks its own letters, and leaves one text", () => {
  const owner = new RichEditingSession("<p>ab</p>", options);
  apply(owner, { type: "select", selection: { anchor: 1, focus: 1 } });
  const preedit = owner.input({ type: "preedit", text: "日本", start: 1, length: 1 });
  expect(preedit.state.composing).toEqual({ start: 1, end: 3 });
  expect(preedit.state.selection).toEqual({ anchor: 2, focus: 3 });
  expect(preedit.presentation.treeSelection).toEqual({
    anchor: { path: [0, 0], offset: 2 },
    focus: { path: [0, 0], offset: 3 },
  });
  const committed = owner.input({ type: "commit-composition", text: "日本語" });
  expect(
    committed.document.current.root.childNodes[0]?.childNodes.map((node) => node.data),
  ).toEqual(["a日本語b"]);
  expect(committed.state.selection).toEqual({ anchor: 4, focus: 4 });
  expect(committed.document.undo).toHaveLength(1);
});
