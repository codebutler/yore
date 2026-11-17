import { required as requireFixture } from "../../../std/testing/required.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import {
  createTelnetParser,
  escapeIac,
  TELNET_BANNER_HOLD_MS,
  telnetGreeting,
  toNvtNewlines,
  wrapTelnetSurface,
} from "./telnet.ts";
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
  expect([...data[0]]).toEqual([65, 66, IAC, 67]);
});

test("parser rejects unknown DO with WONT", () => {
  const replies: Uint8Array[] = [];
  const p = createTelnetParser({
    onData: () => {},
    onReply: (b) => replies.push(b),
  });
  p.feed(new Uint8Array([IAC, DO, OPT_TTYPE]));
  expect([...replies[0]]).toEqual([IAC, WONT, OPT_TTYPE]);
});

test("parser rejects unknown WILL with DONT", () => {
  const replies: Uint8Array[] = [];
  const p = createTelnetParser({
    onData: () => {},
    onReply: (b) => replies.push(b),
  });
  p.feed(new Uint8Array([IAC, WILL, OPT_TTYPE]));
  expect([...replies[0]]).toEqual([IAC, DONT, OPT_TTYPE]);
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

test("toNvtNewlines turns bare LF into CRLF", () => {
  expect([...toNvtNewlines(new TextEncoder().encode("a\nb\n"))]).toEqual([
    ...new TextEncoder().encode("a\r\nb\r\n"),
  ]);
  // Already CRLF — unchanged (same reference when no bare LF).
  const crlf = new TextEncoder().encode("a\r\nb\r\n");
  expect(toNvtNewlines(crlf)).toBe(crlf);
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
  expect([...rawChunks[0]]).toEqual([...telnetGreeting()]);

  const clean: Uint8Array[] = [];
  wrapped.onData((b) => clean.push(b));
  requireFixture(rawOnData, "telnet.test.ts:118: expected rawOnData")(new Uint8Array([104, 105])); // "hi"
  expect(Buffer.from(clean[0]).toString()).toBe("hi");

  requireFixture(
    rawOnData,
    "telnet.test.ts:121: expected rawOnData",
  )(new Uint8Array([IAC, SB, OPT_NAWS, 0, 80, 0, 24, IAC, SE]));
  expect(resizes).toEqual([{ cols: 80, rows: 24 }]);
});

test("wrapTelnetSurface holds shell banner until client negotiates", () => {
  return fixturePromise(() => {
    const rawChunks: Uint8Array[] = [];
    let rawOnData: ((b: Uint8Array) => void) | null = null;
    const raw: ByteSurface = {
      onData(cb) {
        rawOnData = cb;
      },
      onClose() {},
      write(b) {
        rawChunks.push(Uint8Array.from(b));
      },
      close() {},
    };
    const session = {
      write() {},
      onData() {},
      resize() {},
      kill() {},
    } satisfies ShellSession;

    const wrapped = wrapTelnetSurface(raw, session);
    expect(rawChunks).toHaveLength(1); // greeting only
    expect([...rawChunks[0]]).toEqual([...telnetGreeting()]);

    const banner = new TextEncoder().encode("BusyBox ash\n$ ");
    wrapped.write(banner);
    // Still held — must not coalesce with the IAC greeting.
    expect(rawChunks).toHaveLength(1);

    // Client DO/WILL reply means Flynn already TCPRcv'd the IAC alone.
    requireFixture(
      rawOnData,
      "telnet.test.ts:155: expected rawOnData",
    )(new Uint8Array([IAC, DO, OPT_ECHO]));
    expect(rawChunks).toHaveLength(2);
    expect(Buffer.from(rawChunks[1]).toString()).toBe("BusyBox ash\r\n$ ");
  });
});

test(
  "wrapTelnetSurface releases held banner after TELNET_BANNER_HOLD_MS",
  async () => {
    const rawChunks: Uint8Array[] = [];
    const raw: ByteSurface = {
      onData() {},
      onClose() {},
      write(b) {
        rawChunks.push(Uint8Array.from(b));
      },
      close() {},
    };
    const session = {
      write() {},
      onData() {},
      resize() {},
      kill() {},
    } satisfies ShellSession;

    const wrapped = wrapTelnetSurface(raw, session);
    wrapped.write(new TextEncoder().encode("ABC\n$ "));
    expect(rawChunks).toHaveLength(1);

    // Still held well before the fallback (client-reply is the fast path).
    await Bun.sleep(50);
    expect(rawChunks).toHaveLength(1);

    await Bun.sleep(TELNET_BANNER_HOLD_MS);
    expect(rawChunks).toHaveLength(2);
    expect(Buffer.from(rawChunks[1]).toString()).toBe("ABC\r\n$ ");
  },
  { timeout: TELNET_BANNER_HOLD_MS + 2000 },
);

test(
  "wrapTelnetSurface coalesces multiple held PTY chunks into one write",
  async () => {
    const rawChunks: Uint8Array[] = [];
    const raw: ByteSurface = {
      onData() {},
      onClose() {},
      write(b) {
        rawChunks.push(Uint8Array.from(b));
      },
      close() {},
    };
    const session = {
      write() {},
      onData() {},
      resize() {},
      kill() {},
    } satisfies ShellSession;

    const wrapped = wrapTelnetSurface(raw, session);
    wrapped.write(new TextEncoder().encode("\n\n"));
    wrapped.write(new TextEncoder().encode("BusyBox ash\n$ "));
    expect(rawChunks).toHaveLength(1); // greeting only

    await Bun.sleep(TELNET_BANNER_HOLD_MS);
    expect(rawChunks).toHaveLength(2);
    expect(Buffer.from(rawChunks[1]).toString()).toBe("\r\n\r\nBusyBox ash\r\n$ ");
  },
  { timeout: TELNET_BANNER_HOLD_MS + 2000 },
);
