import { expect, test } from "bun:test";
import { createTelnetParser, escapeIac, telnetGreeting, wrapTelnetSurface } from "./telnet.ts";
import type { ByteSurface, ShellSession } from "./types.ts";

const IAC = 255;
const DO = 253;
const WILL = 251;
const WONT = 252;
const DONT = 254;
const SB = 250;
const SE = 240;
const OPT_ECHO = 1;
const OPT_SGA = 3;
const OPT_NAWS = 31;
const OPT_TTYPE = 24;

test("telnetGreeting offers ECHO, SGA, NAWS", () => {
  const g = telnetGreeting();
  expect([...g]).toEqual([IAC, WILL, OPT_ECHO, IAC, WILL, OPT_SGA, IAC, DO, OPT_NAWS]);
});

test("parser strips IAC and delivers clean data", () => {
  const data: Uint8Array[] = [];
  const replies: Uint8Array[] = [];
  const p = createTelnetParser({
    onData: (b) => data.push(b),
    onReply: (b) => replies.push(b),
  });
  p.feed(new Uint8Array([65, 66, IAC, IAC, 67])); // AB + literal 0xFF + C
  expect([...data[0]!]).toEqual([65, 66, IAC, 67]);
});

test("parser rejects unknown DO with WONT", () => {
  const replies: Uint8Array[] = [];
  const p = createTelnetParser({
    onData: () => {},
    onReply: (b) => replies.push(b),
  });
  p.feed(new Uint8Array([IAC, DO, OPT_TTYPE]));
  expect([...replies[0]!]).toEqual([IAC, WONT, OPT_TTYPE]);
});

test("parser rejects unknown WILL with DONT", () => {
  const replies: Uint8Array[] = [];
  const p = createTelnetParser({
    onData: () => {},
    onReply: (b) => replies.push(b),
  });
  p.feed(new Uint8Array([IAC, WILL, OPT_TTYPE]));
  expect([...replies[0]!]).toEqual([IAC, DONT, OPT_TTYPE]);
});

test("parser handles NAWS subnegotiation", () => {
  let naws: { cols: number; rows: number } | null = null;
  const p = createTelnetParser({
    onData: () => {},
    onReply: () => {},
    onNaws: (cols, rows) => {
      naws = { cols, rows };
    },
  });
  // IAC SB NAWS cols=100 rows=40 IAC SE
  p.feed(new Uint8Array([IAC, SB, OPT_NAWS, 0, 100, 0, 40, IAC, SE]));
  expect(naws).toEqual({ cols: 100, rows: 40 });
});

test("escapeIac doubles 0xFF", () => {
  expect([...escapeIac(new Uint8Array([1, IAC, 2]))]).toEqual([1, IAC, IAC, 2]);
  const plain = new Uint8Array([1, 2, 3]);
  expect(escapeIac(plain)).toBe(plain); // same reference when no IAC
});

test("wrapTelnetSurface sends greeting and forwards clean bytes", () => {
  const rawChunks: Uint8Array[] = [];
  let rawOnData: ((b: Uint8Array) => void) | null = null;
  const raw: ByteSurface = {
    onData(cb) {
      rawOnData = cb;
    },
    onClose() {},
    write(b) {
      rawChunks.push(b);
    },
    close() {},
  };
  const resizes: { cols: number; rows: number }[] = [];
  const session = {
    write() {},
    onData() {},
    resize(cols: number, rows: number) {
      resizes.push({ cols, rows });
    },
    kill() {},
  } satisfies ShellSession;

  const wrapped = wrapTelnetSurface(raw, session);
  expect([...rawChunks[0]!]).toEqual([...telnetGreeting()]);

  const clean: Uint8Array[] = [];
  wrapped.onData((b) => clean.push(b));
  rawOnData!(new Uint8Array([104, 105])); // "hi"
  expect(Buffer.from(clean[0]!).toString()).toBe("hi");

  rawOnData!(new Uint8Array([IAC, SB, OPT_NAWS, 0, 80, 0, 24, IAC, SE]));
  expect(resizes).toEqual([{ cols: 80, rows: 24 }]);
});
