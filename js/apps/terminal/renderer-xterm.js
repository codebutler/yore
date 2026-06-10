// js/apps/terminal/renderer-xterm.js — the DEFAULT renderer. Wraps xterm.js in
// the byte-duplex interface (write bytes in → glyphs; keys → bytes out;
// resize) that the Terminal app and session speak. renderer-ghostty.js
// implements the identical shape over ghostty-web, so the "+" menu can pick
// either at tab-creation time and nothing downstream changes.

import { Terminal, FitAddon } from "../../../vendor/xterm/xterm.mjs";

const enc = new TextEncoder();

// A dark, OS-flavored theme (terminals are conventionally dark; theming off
// the desktop tokens is a follow-up).
const THEME = {
  background: "#14161a",
  foreground: "#d6dae0",
  cursor: "#7fd1b9",
  selectionBackground: "#33405a",
  black: "#14161a",
  brightBlack: "#5a626e",
  red: "#e06c75",
  green: "#98c379",
  yellow: "#e5c07b",
  blue: "#61afef",
  magenta: "#c678dd",
  cyan: "#56b6c2",
  white: "#d6dae0",
};

/**
 * @returns {{
 *   write: (b: Uint8Array) => void,
 *   onData: (cb: (b: Uint8Array) => void) => () => void,
 *   onResize: (cb: (cols: number, rows: number) => void) => () => void,
 *   open: (el: HTMLElement) => void,
 *   fit: () => void,
 *   cols: () => number, rows: () => number,
 *   focus: () => void,
 *   onTitle: (cb: (title: string) => void) => () => void,
 *   onKey: (cb: (e: KeyboardEvent) => boolean) => void,
 *   dispose: () => void,
 * }}
 */
export function createXtermRenderer() {
  const term = new Terminal({
    fontFamily: "'VT323', monospace",
    fontSize: 17,
    lineHeight: 1.0,
    cursorBlink: true,
    // coreutils + the shell emit bare \n; convert to \r\n so lines don't
    // staircase (the v1 session doesn't run output through the pty's ONLCR).
    convertEol: true,
    theme: THEME,
    scrollback: 2000,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);

  const dataCbs = new Set();
  const resizeCbs = new Set();
  term.onData((s) => {
    const bytes = enc.encode(s);
    for (const cb of dataCbs) cb(bytes);
  });
  term.onResize(({ cols, rows }) => {
    for (const cb of resizeCbs) cb(cols, rows);
  });

  const safeFit = () => {
    try {
      fit.fit();
    } catch {
      /* not yet laid out */
    }
  };

  return {
    write: (bytes) => term.write(bytes),
    onData: (cb) => (dataCbs.add(cb), () => dataCbs.delete(cb)),
    onResize: (cb) => (resizeCbs.add(cb), () => resizeCbs.delete(cb)),
    open: (el) => {
      term.open(el);
      safeFit();
    },
    fit: safeFit,
    cols: () => term.cols,
    rows: () => term.rows,
    focus: () => term.focus(),
    // OSC 0/2 title (the shell sets it to cwd/command) → tab label. xterm parses
    // titles at the VT level for byte input, so its native event is enough.
    onTitle: (cb) => {
      const d = term.onTitleChange(cb);
      return () => d.dispose();
    },
    // The app intercepts tab shortcuts (new/close/cycle) here: returning
    // false swallows the key so xterm never forwards it to the shell.
    onKey: (cb) => term.attachCustomKeyEventHandler(cb),
    dispose: () => term.dispose(),
  };
}
