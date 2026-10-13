// @ts-nocheck
import { test, expect, describe } from "bun:test";
import { createReadline } from "./readline.ts";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);

const UP = [0x1b, 0x5b, 0x41];
const DOWN = [0x1b, 0x5b, 0x42];
const LEFT = [0x1b, 0x5b, 0x44];
const RIGHT = [0x1b, 0x5b, 0x43];
const HOME = [0x1b, 0x5b, 0x48];

function mk(opts = {}) {
  const out = [];
  const rl = createReadline({
    write: (b) => out.push(dec(b)),
    prompt: "$ ",
    ps2: "> ",
    history: opts.history,
    accept: opts.accept,
    complete: opts.complete,
  });
  return { rl, echo: () => out.join("") };
}
const type = (rl, s) => rl.feed(enc(s));
const keys = (rl, arr) => rl.feed(Uint8Array.from(arr));
const CR = (rl) => rl.feed(Uint8Array.of(0x0d));
const ctrl = (rl, code) => rl.feed(Uint8Array.of(code));

describe("basic editing", () => {
  test("UTF-8 commits and paste survive every byte boundary", async () => {
    const command = "echo 日本 café 👋";
    const bytes = enc(command);
    for (let split = 0; split <= bytes.length; split++) {
      const { rl, echo } = mk();
      const pending = rl.read();
      rl.feed(bytes.slice(0, split));
      rl.feed(bytes.slice(split));
      CR(rl);
      expect(await pending).toBe(command);
      expect(echo()).toContain(command);
    }
  });

  test("UTF-8 decoder state belongs to each editor and also feeds reverse search", async () => {
    const first = mk();
    const second = mk({ history: ["echo 日本"] });
    const pending = first.rl.read();
    const bytes = enc("日");
    first.rl.feed(bytes.slice(0, 1));
    const searched = second.rl.read();
    ctrl(second.rl, 0x12);
    for (const byte of enc("日本")) second.rl.feed(Uint8Array.of(byte));
    CR(second.rl);
    expect(await searched).toBe("echo 日本");
    first.rl.feed(bytes.slice(1));
    CR(first.rl);
    expect(await pending).toBe("日");
  });

  test("types a line and submits on Enter", async () => {
    const { rl } = mk();
    const p = rl.read();
    type(rl, "hello");
    CR(rl);
    expect(await p).toBe("hello");
  });

  test("backspace deletes before the cursor", async () => {
    const { rl } = mk();
    const p = rl.read();
    type(rl, "hello");
    ctrl(rl, 0x7f);
    CR(rl);
    expect(await p).toBe("hell");
  });

  test("insert mid-line via ←", async () => {
    const { rl } = mk();
    const p = rl.read();
    type(rl, "ac");
    keys(rl, LEFT);
    type(rl, "b");
    CR(rl);
    expect(await p).toBe("abc");
  });

  test("^A home + insert; ^E end", async () => {
    const { rl } = mk();
    const p = rl.read();
    type(rl, "bc");
    ctrl(rl, 0x01); // ^A
    type(rl, "a");
    ctrl(rl, 0x05); // ^E
    type(rl, "d");
    CR(rl);
    expect(await p).toBe("abcd");
  });

  test("Home key and arrows move the cursor", async () => {
    const { rl } = mk();
    const p = rl.read();
    type(rl, "23");
    keys(rl, HOME);
    type(rl, "1");
    keys(rl, RIGHT);
    keys(rl, RIGHT);
    type(rl, "4");
    CR(rl);
    expect(await p).toBe("1234");
  });
});

describe("kill & yank", () => {
  test("^W kills the previous word", async () => {
    const { rl } = mk();
    const p = rl.read();
    type(rl, "foo bar");
    ctrl(rl, 0x17);
    CR(rl);
    expect(await p).toBe("foo ");
  });

  test("^U kills to start; ^Y yanks it back", async () => {
    const { rl } = mk();
    const p = rl.read();
    type(rl, "hello");
    ctrl(rl, 0x15); // kill "hello"
    ctrl(rl, 0x19); // yank
    CR(rl);
    expect(await p).toBe("hello");
  });

  test("^K kills to end", async () => {
    const { rl } = mk();
    const p = rl.read();
    type(rl, "abcdef");
    keys(rl, HOME);
    keys(rl, RIGHT);
    keys(rl, RIGHT);
    ctrl(rl, 0x0b); // ^K from index 2
    CR(rl);
    expect(await p).toBe("ab");
  });
});

describe("history", () => {
  test("↑/↓ navigate, restoring the draft", async () => {
    const { rl } = mk({ history: ["first", "second"] });
    const p = rl.read();
    type(rl, "dr");
    keys(rl, UP); // → "second"
    keys(rl, UP); // → "first"
    keys(rl, DOWN); // → "second"
    keys(rl, DOWN); // → draft "dr"
    CR(rl);
    expect(await p).toBe("dr");
  });

  test("a submitted line is appended to history", async () => {
    const hist = [];
    const { rl } = mk({ history: hist });
    const p = rl.read();
    type(rl, "remembered");
    CR(rl);
    await p;
    expect(hist).toEqual(["remembered"]);
  });
});

describe("multi-line continuation (PS2)", () => {
  test("Enter on an incomplete command prompts for more, then submits joined", async () => {
    const accept = (t) => t.includes("done");
    const { rl, echo } = mk({ accept });
    const p = rl.read();
    type(rl, "for x");
    CR(rl); // incomplete → continuation
    type(rl, "done");
    CR(rl); // complete
    expect(await p).toBe("for x\ndone");
    expect(echo()).toContain("> "); // PS2 was shown
  });
});

describe("interrupt & EOF", () => {
  test("^C discards the line and keeps editing", async () => {
    const { rl, echo } = mk();
    const p = rl.read();
    type(rl, "garbage");
    ctrl(rl, 0x03); // ^C
    type(rl, "ok");
    CR(rl);
    expect(await p).toBe("ok");
    expect(echo()).toContain("^C");
  });

  test("^D on an empty line is EOF (null)", async () => {
    const { rl } = mk();
    const p = rl.read();
    ctrl(rl, 0x04);
    expect(await p).toBeNull();
  });

  test("^D with content deletes forward", async () => {
    const { rl } = mk();
    const p = rl.read();
    type(rl, "ab");
    keys(rl, HOME);
    ctrl(rl, 0x04); // delete 'a'
    CR(rl);
    expect(await p).toBe("b");
  });
});

describe("tab completion", () => {
  test("a single candidate is inserted with a trailing space", async () => {
    const complete = (line) => ({ start: 0, end: line.length, candidates: ["echo"] });
    const { rl } = mk({ complete });
    const p = rl.read();
    type(rl, "ec");
    ctrl(rl, 0x09); // Tab
    CR(rl);
    expect(await p).toBe("echo ");
  });

  test("multiple candidates extend to the common prefix", async () => {
    const complete = () => ({ start: 0, end: 2, candidates: ["echo", "echox"] });
    const { rl } = mk({ complete });
    const p = rl.read();
    type(rl, "ec");
    ctrl(rl, 0x09);
    CR(rl);
    expect(await p).toBe("echo");
  });

  test("a directory candidate is inserted with a trailing slash, no space", async () => {
    const complete = (line) => ({ start: 0, end: line.length, candidates: ["Documents/"] });
    const { rl } = mk({ complete });
    const p = rl.read();
    type(rl, "Doc");
    ctrl(rl, 0x09); // Tab
    CR(rl);
    expect(await p).toBe("Documents/");
  });

  test("an async completer resolves before the next read delivers the line", async () => {
    const complete = (line) =>
      Promise.resolve({ start: 0, end: line.length, candidates: ["readme.txt"] });
    const { rl } = mk({ complete });
    const p = rl.read();
    type(rl, "read");
    ctrl(rl, 0x09); // Tab — completion resolves on a microtask
    await Promise.resolve(); // let the completer's promise settle
    CR(rl);
    expect(await p).toBe("readme.txt ");
  });

  test("a stale async completion is discarded when the line moved", async () => {
    const complete = (line) =>
      Promise.resolve({ start: 0, end: line.length, candidates: ["readme.txt"] });
    const { rl } = mk({ complete });
    const p = rl.read();
    type(rl, "read");
    ctrl(rl, 0x09); // Tab snapshots "read"
    type(rl, "x"); // line moves to "readx" before the promise resolves
    await Promise.resolve();
    CR(rl);
    expect(await p).toBe("readx");
  });
});

describe("reverse search (^R)", () => {
  test("^R finds the most recent match; repeated ^R goes older; Enter accepts", async () => {
    const { rl } = mk({ history: ["echo hi", "ls -la", "echo bye"] });
    const p = rl.read();
    ctrl(rl, 0x12); // ^R
    type(rl, "echo"); // matches "echo bye" (most recent)
    ctrl(rl, 0x12); // older → "echo hi"
    CR(rl); // accept
    expect(await p).toBe("echo hi");
  });

  test("ESC cancels the search", async () => {
    const { rl } = mk({ history: ["echo hi"] });
    const p = rl.read();
    type(rl, "x");
    ctrl(rl, 0x12);
    type(rl, "echo");
    ctrl(rl, 0x1b); // ESC cancels → line cleared
    type(rl, "y");
    CR(rl);
    expect(await p).toBe("y");
  });
});

describe("read queue", () => {
  test("a line fed before read() is delivered by the next read()", async () => {
    const { rl } = mk();
    type(rl, "queued");
    CR(rl);
    expect(await rl.read()).toBe("queued");
  });

  test("successive reads share history", async () => {
    const hist = [];
    const { rl } = mk({ history: hist });
    let p = rl.read();
    type(rl, "one");
    CR(rl);
    await p;
    p = rl.read();
    keys(rl, UP); // recall "one"
    CR(rl);
    expect(await p).toBe("one");
  });
});
