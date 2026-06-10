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
 *   onTitle: (cb: (title: string) => void) => () => void,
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
    theme: THEME,
    scrollback: 2000,
  });

  // The v1 session emits bare \n (no ONLCR through the pty), which staircases
  // unless converted to \r\n. ghostty-web HAS a convertEol option, but it only
  // fires for string input — we write raw bytes, so it's a no-op for us. Do the
  // CR insertion on the byte stream ourselves: prepend \r to any \n not already
  // preceded by \r (prevByte tracks the boundary so a \r\n split across two
  // write() chunks isn't doubled). Bytes (not a decoded string) so ghostty's
  // WASM parser keeps doing the UTF-8 stream-decoding.
  let prevByte = 0;
  function convertEol(bytes) {
    const out = new Uint8Array(bytes.length * 2);
    let j = 0;
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b === 0x0a && prevByte !== 0x0d) out[j++] = 0x0d;
      out[j++] = b;
      prevByte = b;
    }
    return out.subarray(0, j);
  }
  const fit = new FitAddon();
  term.loadAddon(fit);

  // OSC 0/2 title (the shell sets it to cwd/command) → tab label. ghostty-web
  // HAS title detection, but — like convertEol — it only runs for string input,
  // so it never fires for our byte writes. Scan the byte stream for the OSC
  // sequence ourselves: ESC ] (0|1|2) ; <text> (BEL | ESC \). The state survives
  // across write() chunks so a sequence split mid-stream still resolves.
  const titleCbs = new Set();
  let oscState = 0; // 0 normal · 1 after ESC · 2 in OSC payload · 3 ESC inside payload (maybe ST)
  let oscBuf = [];
  function fireOsc() {
    const m = /^([012]);([\s\S]*)$/.exec(new TextDecoder().decode(new Uint8Array(oscBuf)));
    if (m && (m[1] === "0" || m[1] === "2")) for (const cb of titleCbs) cb(m[2]);
  }
  function scanTitle(bytes) {
    if (!titleCbs.size) return;
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (oscState === 0) oscState = b === 0x1b ? 1 : 0;
      else if (oscState === 1) (oscState = b === 0x5d ? 2 : 0), oscState === 2 && (oscBuf = []);
      else if (oscState === 2) {
        if (b === 0x07) (fireOsc(), (oscState = 0)); // BEL terminates
        else if (b === 0x1b) oscState = 3; // maybe ST (ESC \)
        else if (oscBuf.length < 1024) oscBuf.push(b);
      } else if (b === 0x5c) (fireOsc(), (oscState = 0)); // ESC \ = ST terminates
      else oscState = 2; // lone ESC mid-OSC: ignore it, keep collecting
    }
  }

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
    write: (bytes) => {
      scanTitle(bytes);
      term.write(convertEol(bytes));
    },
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
    onTitle: (cb) => (titleCbs.add(cb), () => titleCbs.delete(cb)),
    // ghostty-web INVERTS xterm's custom-key-handler contract: a truthy
    // return means "swallow this key" (it preventDefaults + stops), whereas
    // xterm treats truthy as "keep processing". The app's handleKey uses the
    // xterm convention (true = pass through, false = swallow our shortcut), so
    // flip the result here — otherwise ghostty swallows every keystroke.
    onKey: (cb) => term.attachCustomKeyEventHandler((e) => !cb(e)),
    dispose: () => term.dispose(),
  };
}
