// Pty — a pseudo-terminal pair (§7.1 of docs/terminal.md). Two byte
// directions cross-wired through a LineDiscipline, plus a window size:
//
//   master.write(keys) ─▶ line discipline ─▶ echo ─▶ master.onData (renderer)
//                                          └▶ cooked line ─▶ slave (stdin)
//   slave.write(out)   ───────────────────────────────────▶ master.onData
//
// The *master* is the terminal side (the renderer writes keystrokes in and
// renders bytes that come out). The *slave* is the process side: a single
// duplex fd, exactly like a Unix tty — the process READS its stdin from it
// (cooked input lines, or raw bytes) and WRITES its stdout/stderr to it
// (which flow straight to the master for display).
//
// Pure ES module — no DOM, no timers, no kernel dependency (the kernel wires
// signals to process groups; here we just surface them via onSignal). Built
// on Stream (kernel/stream.js) + LineDiscipline (line-discipline.js), both
// `bun test`-friendly, so the whole pty is testable headless.

import { Stream } from "../kernel/stream.ts";
import { LineDiscipline } from "./line-discipline.ts";

const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;

/**
 * @param {{ cols?: number, rows?: number }} [opts]
 * @returns {{
 *   master: { write(b: Uint8Array): void, onData(cb: (b: Uint8Array)=>void): () => void },
 *   slave: object,
 *   ld: LineDiscipline,
 *   setWinsize(cols: number, rows: number): void,
 *   winsize(): { cols: number, rows: number },
 *   onSignal(cb: (sig: string) => void): () => void,
 *   onResize(cb: (size: { cols: number, rows: number }) => void): () => void,
 *   close(): void,
 * }}
 */
export function openPty(opts: { cols?: number; rows?: number; } = {}): {
    master: { write(b: Uint8Array): void; onData(cb: (b: Uint8Array) => void): () => void; };
    slave: object;
    ld: LineDiscipline;
    setWinsize(cols: number, rows: number): void;
    winsize(): { cols: number; rows: number; };
    onSignal(cb: (sig: string) => void): () => void;
    onResize(cb: (size: { cols: number; rows: number; }) => void): () => void;
    close(): void;
} {
  // The process reads cooked/raw input from here (its stdin).
  const slaveIn = new Stream();
  // The process writes stdout/stderr here; it's pumped to the master.
  const slaveOut = new Stream();

  /** @type {Set<(b: Uint8Array) => void>} terminal-side output listeners */
  const masterListeners: Set<(b: Uint8Array) => void> = new Set();
  /** @type {Set<(sig: string) => void>} */
  const signalListeners: Set<(sig: string) => void> = new Set();
  /** @type {Set<(size: { cols: number, rows: number }) => void>} */
  const resizeListeners: Set<(size: { cols: number; rows: number; }) => void> = new Set();

  let cols = opts.cols ?? DEFAULT_COLS;
  let rows = opts.rows ?? DEFAULT_ROWS;

  const emitMaster = (bytes: Uint8Array<ArrayBufferLike>) => {
    for (const cb of masterListeners) cb(bytes);
  };

  const ld = new LineDiscipline({
    onEcho: emitMaster, // edits/echo drawn back on the terminal
    onLine: (line) => slaveIn.write(line), // cooked line -> process stdin
    onRaw: (bytes) => slaveIn.write(bytes), // raw passthrough -> process stdin
    onSignal: (sig) => {
      for (const cb of signalListeners) cb(sig);
    },
    onEof: () => slaveIn.end(), // ^D on empty line -> EOF on stdin
  });

  // Program output flows straight to the terminal.
  slaveOut.onData(emitMaster);

  const master = {
    write: (bytes: string | any[] | Uint8Array<ArrayBuffer>) => ld.write(bytes),
    onData: (cb: { (b: Uint8Array): void; (b: Uint8Array): void; }) => {
      masterListeners.add(cb);
      return () => masterListeners.delete(cb);
    },
  };

  // The slave is one duplex fd: read side ← slaveIn (stdin), write side →
  // slaveOut (stdout/stderr → master). Satisfies the Stream-ish surface a
  // process expects for fd 0/1/2.
  const slave = {
    read: () => slaveIn.read(),
    readAll: () => slaveIn.readAll(),
    onData: (cb: (b: Uint8Array) => void) => slaveIn.onData(cb),
    onEnd: (cb: () => void) => slaveIn.onEnd(cb),
    [Symbol.asyncIterator]: () => slaveIn[Symbol.asyncIterator](),
    write: (bytes: Uint8Array<ArrayBufferLike>) => slaveOut.write(bytes),
    end: () => slaveOut.end(),
    get closed() {
      return slaveIn.closed;
    },
  };

  const setWinsize = (c: number, r: number) => {
    cols = c;
    rows = r;
    // The kernel turns this into SIGWINCH for the foreground group; the shell
    // also refreshes $COLUMNS/$LINES. Here we just surface the event.
    for (const cb of signalListeners) cb("SIGWINCH");
    for (const cb of resizeListeners) cb({ cols, rows });
  };

  return {
    master,
    slave,
    ld,
    setWinsize,
    winsize: () => ({ cols, rows }),
    onSignal: (cb) => {
      signalListeners.add(cb);
      return () => signalListeners.delete(cb);
    },
    onResize: (cb) => {
      resizeListeners.add(cb);
      return () => resizeListeners.delete(cb);
    },
    close: () => {
      slaveIn.end();
      slaveOut.end();
      masterListeners.clear();
      signalListeners.clear();
      resizeListeners.clear();
    },
  };
}
