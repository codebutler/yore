// js/apps/terminal/renderer-ghostty.js — the optional Ghostty renderer. Wraps
// ghostty-web (Ghostty's VT100 parser compiled to WASM + a Canvas renderer) in
// the exact same byte-duplex interface as renderer-xterm.js, so the Terminal
// app and session are renderer-agnostic — only the "+" menu picks which one.
//
// vs xterm.js: ghostty-web parses with the same Zig VT engine as native
// Ghostty (better grapheme/RTL handling, OSC8 links, mouse text selection via
// navigator.clipboard). It does NOT render inline images — its Canvas draws
// text only, and libghostty's render-state API doesn't expose kitty/sixel
// image data — so kitty graphics is unsupported on either renderer.
//
// init() (idempotent, module-cached) compiles the inlined WASM once before any
// Terminal is constructed; the module is dynamically imported only when a
// Ghostty tab is opened, so xterm-default launches never pay for it.

import { init, Terminal, FitAddon } from "../../../vendor/ghostty/ghostty.mjs";

const enc = new TextEncoder();

// Same dark, OS-flavored theme as the xterm renderer so the two are visually
// consistent (theming off the desktop tokens is a shared follow-up).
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

let initPromise = null;
function ensureInit() {
  return (initPromise ||= init());
}

/**
 * @returns {Promise<{
 *   write: (b: Uint8Array) => void,
 *   onData: (cb: (b: Uint8Array) => void) => () => void,
 *   onResize: (cb: (cols: number, rows: number) => void) => () => void,
 *   open: (el: HTMLElement) => void,
 *   fit: () => void,
 *   cols: () => number, rows: () => number,
 *   focus: () => void,
 *   onKey: (cb: (e: KeyboardEvent) => boolean) => void,
 *   dispose: () => void,
 * }>}
 */
export async function createGhosttyRenderer() {
  await ensureInit();

  const term = new Terminal({
    fontFamily: "'VT323', monospace",
    fontSize: 17,
    cursorBlink: true,
    // The v1 session emits bare \n (no ONLCR through the pty); convert to
    // \r\n so lines don't staircase — same as the xterm renderer.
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
    // ghostty-web INVERTS xterm's custom-key-handler contract: a truthy
    // return means "swallow this key" (it preventDefaults + stops), whereas
    // xterm treats truthy as "keep processing". The app's handleKey uses the
    // xterm convention (true = pass through, false = swallow our shortcut), so
    // flip the result here — otherwise ghostty swallows every keystroke.
    onKey: (cb) => term.attachCustomKeyEventHandler((e) => !cb(e)),
    dispose: () => term.dispose(),
  };
}
