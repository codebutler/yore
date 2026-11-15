import { test, expect, describe } from "bun:test";
import { LineDiscipline } from "./line-discipline.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
type LineDisciplineOptions = NonNullable<ConstructorParameters<typeof LineDiscipline>[0]>;

/** Build a discipline that captures all outputs into arrays. */
function harness(opts: LineDisciplineOptions = {}) {
  const echo: string[] = [];
  const lines: string[] = [];
  const raw: string[] = [];
  const signals: string[] = [];
  let eof = 0;
  const ld = new LineDiscipline({
    onEcho: (b) => echo.push(dec(b)),
    onLine: (b) => lines.push(dec(b)),
    onRaw: (b) => raw.push(dec(b)),
    onSignal: (s) => signals.push(s),
    onEof: () => eof++,
    ...opts,
  });
  return {
    ld,
    type: (s: string) => {
      ld.write(enc(s));
    },
    byte: (n: number) => {
      ld.write(Uint8Array.of(n));
    },
    echo: () => echo.join(""),
    lines,
    raw: () => raw.join(""),
    rawChunks: raw,
    signals,
    eofCount: () => eof,
  };
}

describe("canonical mode", () => {
  test("buffers a line and delivers it with \\n on Enter", () => {
    const h = harness();
    h.type("ls -la");
    expect(h.lines).toEqual([]); // not delivered until Enter
    h.type("\r");
    expect(h.lines).toEqual(["ls -la\n"]);
  });

  test("echoes typed characters and CRLF on Enter", () => {
    const h = harness();
    h.type("hi\r");
    expect(h.echo()).toBe("hi\r\n");
  });

  test("\\n also terminates a line", () => {
    const h = harness();
    h.type("x\n");
    expect(h.lines).toEqual(["x\n"]);
  });

  test("two lines deliver separately", () => {
    const h = harness();
    h.type("one\rtwo\r");
    expect(h.lines).toEqual(["one\n", "two\n"]);
  });
});

describe("line editing", () => {
  test("backspace (DEL) erases the last char and echoes destructive bs", () => {
    const h = harness();
    h.type("ab");
    h.byte(0x7f); // DEL
    h.type("\r");
    expect(h.lines).toEqual(["a\n"]);
    expect(h.echo()).toBe("ab\b \b\r\n");
  });

  test("^H also erases", () => {
    const h = harness();
    h.type("ab");
    h.byte(0x08); // ^H
    h.type("\r");
    expect(h.lines).toEqual(["a\n"]);
  });

  test("backspace on empty line does nothing", () => {
    const h = harness();
    h.byte(0x7f);
    h.type("\r");
    expect(h.lines).toEqual(["\n"]);
  });

  test("^U kills the whole line", () => {
    const h = harness();
    h.type("garbage");
    h.byte(0x15); // ^U
    h.type("ok\r");
    expect(h.lines).toEqual(["ok\n"]);
  });

  test("^W erases the trailing word (and its leading spaces)", () => {
    const h = harness();
    h.type("foo bar");
    h.byte(0x17); // ^W
    h.type("\r");
    expect(h.lines).toEqual(["foo \n"]);
  });

  test("^W with trailing spaces removes spaces then the word", () => {
    const h = harness();
    h.type("foo bar   ");
    h.byte(0x17);
    h.type("\r");
    expect(h.lines).toEqual(["foo \n"]);
  });
});

describe("signals (ISIG)", () => {
  test("^C raises SIGINT, discards the line, echoes ^C", () => {
    const h = harness();
    h.type("half");
    h.byte(0x03); // ^C
    expect(h.signals).toEqual(["SIGINT"]);
    h.type("new\r");
    expect(h.lines).toEqual(["new\n"]); // partial line was dropped
    expect(h.echo()).toContain("^C\r\n");
  });

  test("^Z raises SIGTSTP", () => {
    const h = harness();
    h.byte(0x1a);
    expect(h.signals).toEqual(["SIGTSTP"]);
  });

  test("^\\ raises SIGQUIT", () => {
    const h = harness();
    h.byte(0x1c);
    expect(h.signals).toEqual(["SIGQUIT"]);
  });

  test("ISIG off: ^C is buffered as a literal byte", () => {
    const h = harness();
    h.ld.isig = false;
    h.byte(0x03);
    h.type("\r");
    expect(h.signals).toEqual([]);
    expect(h.lines[0]).toBe("\x03\n");
  });
});

describe("EOF (^D)", () => {
  test("^D on empty line emits EOF", () => {
    const h = harness();
    h.byte(0x04);
    expect(h.eofCount()).toBe(1);
    expect(h.lines).toEqual([]);
  });

  test("^D with pending input flushes the line without a newline", () => {
    const h = harness();
    h.type("partial");
    h.byte(0x04);
    expect(h.eofCount()).toBe(0);
    expect(h.lines).toEqual(["partial"]); // no trailing \n
  });
});

describe("echo policy", () => {
  test("echo off suppresses character echo (password read)", () => {
    const h = harness();
    h.ld.echo = false;
    h.type("secret\r");
    expect(h.echo()).toBe("");
    expect(h.lines).toEqual(["secret\n"]);
  });
});

describe("raw mode", () => {
  test("passes every byte straight through, no echo, no line buffer", () => {
    const h = harness({ mode: "raw" });
    h.type("abc");
    expect(h.raw()).toBe("abc");
    expect(h.echo()).toBe("");
    expect(h.lines).toEqual([]);
  });

  test("control bytes pass through in raw (ISIG off by default)", () => {
    const h = harness({ mode: "raw" });
    h.byte(0x03); // ^C
    expect(h.signals).toEqual([]);
    expect(h.raw()).toBe("\x03");
  });

  test("Enter is not special in raw mode", () => {
    const h = harness({ mode: "raw" });
    h.type("a\r");
    expect(h.lines).toEqual([]);
    expect(h.raw()).toBe("a\r");
  });

  test("setMode toggles cleanly back to canonical", () => {
    const h = harness({ mode: "raw" });
    h.ld.setMode("canonical");
    h.type("hi\r");
    expect(h.lines).toEqual(["hi\n"]);
  });

  test("raw mode with isig re-enabled still signals", () => {
    const h = harness({ mode: "raw" });
    h.ld.isig = true;
    h.byte(0x03);
    expect(h.signals).toEqual(["SIGINT"]);
  });

  // #112: a multi-byte escape sequence (arrow key = ESC [ A) must reach the
  // program as ONE chunk, not three single-byte reads — otherwise vi's read_key
  // can't distinguish it from a lone ESC and the arrow degrades to its parts.
  test("an escape sequence is delivered as a single onRaw chunk", () => {
    const h = harness({ mode: "raw" });
    h.ld.write(Uint8Array.of(0x1b, 0x5b, 0x41)); // ESC [ A (Up)
    expect(h.rawChunks.length).toBe(1);
    expect(h.raw()).toBe("\x1b[A");
  });

  test("isig-on raw splits signal bytes but keeps the runs between them whole", () => {
    const h = harness({ mode: "raw" });
    h.ld.isig = true;
    // "ab" + ^C + "cd" → two raw chunks ("ab","cd") with a SIGINT between.
    h.ld.write(Uint8Array.of(0x61, 0x62, 0x03, 0x63, 0x64));
    expect(h.signals).toEqual(["SIGINT"]);
    expect(h.rawChunks).toEqual(["ab", "cd"]);
  });
});

describe("setMode validation", () => {
  test("unknown mode throws", () => {
    const h = harness();
    expect(() => {
      h.ld.setMode("bogus");
    }).toThrow();
  });
});

describe("termios local modes (setLocalModes)", () => {
  // c_lflag bits as a WASI process sets them with tcsetattr (§23.14).
  const ISIG = 0o1;
  const ICANON = 0o2;
  const ECHO = 0o10;

  test("a line editor's raw prompt: no echo, no cooking, ^C is a byte", () => {
    const h = harness();
    h.ld.setLocalModes(0);
    h.type("ls\t");
    h.byte(0x03);
    expect(h.raw()).toBe("ls\t\x03");
    expect(h.echo()).toBe("");
    expect(h.signals).toEqual([]);
  });

  test("restoring the cooked modes cooks and echoes again", () => {
    const h = harness();
    h.ld.setLocalModes(0);
    h.ld.setLocalModes(ISIG | ICANON | ECHO);
    h.type("hi\r");
    expect(h.lines).toEqual(["hi\n"]);
    expect(h.echo()).toBe("hi\r\n");
  });

  test("canonical without ECHO cooks silently (read -s)", () => {
    const h = harness();
    h.ld.setLocalModes(ISIG | ICANON);
    h.type("pw\r");
    expect(h.lines).toEqual(["pw\n"]);
    expect(h.echo()).toBe("");
  });

  test("leaving canonical hands a typed-ahead partial line to the program", () => {
    const h = harness();
    h.type("ec");
    h.ld.setLocalModes(0);
    expect(h.raw()).toBe("ec");
    h.ld.setLocalModes(ISIG | ICANON | ECHO);
    h.type("\r");
    expect(h.lines).toEqual(["\n"]);
  });
});
