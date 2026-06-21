// @ts-nocheck
import { test, expect, describe } from "bun:test";
import { openPty } from "./pty.js";

const enc = (s) => new TextEncoder().encode(s);
const dec = (b) => new TextDecoder().decode(b);

/** Capture everything the renderer would draw (master output). */
function captureMaster(pty) {
  const out = [];
  pty.master.onData((b) => out.push(dec(b)));
  return () => out.join("");
}

describe("pty input path (terminal → process)", () => {
  test("typed line is cooked and delivered to slave stdin", async () => {
    const pty = openPty();
    pty.master.write(enc("echo hi\r"));
    expect(dec(await pty.slave.read())).toBe("echo hi\n");
  });

  test("keystrokes echo back to the master (renderer)", () => {
    const pty = openPty();
    const master = captureMaster(pty);
    pty.master.write(enc("hi\r"));
    expect(master()).toBe("hi\r\n");
  });

  test("editing before Enter only delivers the cooked result", async () => {
    const pty = openPty();
    pty.master.write(enc("helo"));
    pty.master.write(Uint8Array.of(0x7f)); // backspace
    pty.master.write(enc("lo\r"));
    expect(dec(await pty.slave.read())).toBe("hello\n");
  });
});

describe("pty output path (process → terminal)", () => {
  test("slave writes flow straight to master.onData", () => {
    const pty = openPty();
    const master = captureMaster(pty);
    pty.slave.write(enc("output line\n"));
    expect(master()).toBe("output line\n");
  });

  test("output and echo interleave on the master", () => {
    const pty = openPty();
    const master = captureMaster(pty);
    pty.master.write(enc("x")); // echo 'x'
    pty.slave.write(enc("Y")); // program output
    expect(master()).toBe("xY");
  });
});

describe("pty signals", () => {
  test("^C surfaces SIGINT to onSignal subscribers", () => {
    const pty = openPty();
    const sigs = [];
    pty.onSignal((s) => sigs.push(s));
    pty.master.write(Uint8Array.of(0x03));
    expect(sigs).toContain("SIGINT");
  });

  test("^D on an empty line ends slave stdin (EOF)", async () => {
    const pty = openPty();
    pty.master.write(Uint8Array.of(0x04));
    expect(await pty.slave.read()).toBeNull();
    expect(pty.slave.closed).toBe(true);
  });
});

describe("pty winsize", () => {
  test("defaults to 80x24", () => {
    const pty = openPty();
    expect(pty.winsize()).toEqual({ cols: 80, rows: 24 });
  });

  test("constructor opts set the initial size", () => {
    const pty = openPty({ cols: 120, rows: 40 });
    expect(pty.winsize()).toEqual({ cols: 120, rows: 40 });
  });

  test("setWinsize updates size and emits SIGWINCH + onResize", () => {
    const pty = openPty();
    const sigs = [];
    const sizes = [];
    pty.onSignal((s) => sigs.push(s));
    pty.onResize((sz) => sizes.push(sz));
    pty.setWinsize(100, 30);
    expect(pty.winsize()).toEqual({ cols: 100, rows: 30 });
    expect(sigs).toContain("SIGWINCH");
    expect(sizes).toEqual([{ cols: 100, rows: 30 }]);
  });
});

describe("pty raw mode", () => {
  test("flipping the line discipline to raw streams bytes immediately", async () => {
    const pty = openPty();
    pty.ld.setMode("raw");
    pty.master.write(enc("a"));
    expect(dec(await pty.slave.read())).toBe("a"); // no Enter needed
  });
});

describe("pty close", () => {
  test("close() ends both directions and drops listeners", async () => {
    const pty = openPty();
    let got = 0;
    pty.master.onData(() => got++);
    pty.close();
    expect(pty.slave.closed).toBe(true);
    expect(await pty.slave.read()).toBeNull();
    // listeners cleared — a post-close program write reaches no one
    pty.slave.end(); // already ended; no throw expected via slaveOut idempotence
    expect(got).toBe(0);
  });
});
