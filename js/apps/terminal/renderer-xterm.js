// js/apps/terminal/renderer-xterm.js — the xterm.js renderer (the "+" menu's
// alternative to the default Ghostty one). Wraps xterm.js in the byte-duplex
// interface (write bytes in → glyphs; keys → bytes out; resize) that the
// Terminal app and session speak. renderer-ghostty.js implements the identical
// shape over ghostty-web, so nothing downstream changes between them.
//
// xterm.js handles most escape features natively — mouse reporting (DECSET
// 1000/1002/1003/1006), focus reporting (1004), dynamic colors (OSC 10/11/4),
// synchronized output (2026), DECSCUSR cursor shape — emitting input reports
// through onData, which the app already forwards. So unlike the ghostty wrapper
// (which synthesizes those), this wrapper only has to surface the host-action
// OSCs (title, cwd, clipboard) and hyperlink clicks.

import { Terminal, FitAddon } from "../../../vendor/xterm/xterm.mjs";
import {
  createOscScanner,
  pathFromOsc7,
  textFromOsc52,
  parseSimpleNotification,
  createKittyNotifications,
} from "./term-protocol.js";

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
 *   onBell: (cb: () => void) => () => void,
 *   onCwd: (cb: (path: string) => void) => () => void,
 *   onClipboard: (cb: (text: string) => void) => () => void,
 *   onNotify: (cb: (n: { title?: string, body?: string }) => void) => () => void,
 *   onLink: (cb: (url: string) => void) => () => void,
 *   onKey: (cb: (e: KeyboardEvent) => boolean) => void,
 *   dispose: () => void,
 * }}
 */
export function createXtermRenderer() {
  const linkCbs = new Set();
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
    // OSC 8 hyperlinks → the desktop URL dispatcher (Surf / scheme apps),
    // instead of a real browser tab. Ctrl/⌘-click activates, matching terminals.
    linkHandler: {
      activate: (e, uri) => {
        if (e.ctrlKey || e.metaKey || e.type === "click") for (const cb of linkCbs) cb(uri);
      },
    },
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

  // OSC 7 (cwd → new-tab-here), OSC 52 (program → clipboard), and 9/777/99
  // (desktop notification). The bundled xterm build doesn't expose
  // registerOscHandler at runtime, so scan the byte stream ourselves (same
  // scanner + helpers the ghostty wrapper uses) — title (0/2) and bell stay on
  // xterm's native events below.
  const cwdCbs = new Set();
  const clipboardCbs = new Set();
  const notifyCbs = new Set();
  const kittyNotify = createKittyNotifications((n) => {
    for (const cb of notifyCbs) cb(n);
  });
  const scanOsc = createOscScanner((code, payload) => {
    if (code === "7") for (const cb of cwdCbs) cb(pathFromOsc7(payload));
    else if (code === "52") {
      const text = textFromOsc52(payload);
      if (text != null) for (const cb of clipboardCbs) cb(text);
    } else if (code === "99") {
      const semi = payload.indexOf(";");
      kittyNotify(
        semi >= 0 ? payload.slice(0, semi) : "",
        semi >= 0 ? payload.slice(semi + 1) : "",
      );
    } else {
      const n = parseSimpleNotification(code, payload); // OSC 9 / 777
      if (n) for (const cb of notifyCbs) cb(n);
    }
  });

  const safeFit = () => {
    try {
      fit.fit();
    } catch {
      /* not yet laid out */
    }
  };

  const subscribe = (set) => (cb) => (set.add(cb), () => set.delete(cb));

  return {
    write: (bytes) => {
      scanOsc(bytes);
      term.write(bytes);
    },
    onData: subscribe(dataCbs),
    onResize: subscribe(resizeCbs),
    open: (el) => {
      term.open(el);
      safeFit();
    },
    fit: safeFit,
    cols: () => term.cols,
    rows: () => term.rows,
    focus: () => term.focus(),
    // xterm parses titles at the VT level for byte input, so its native events
    // are enough; same for the bell.
    onTitle: (cb) => {
      const d = term.onTitleChange(cb);
      return () => d.dispose();
    },
    onBell: (cb) => {
      const d = term.onBell(cb);
      return () => d.dispose();
    },
    onCwd: subscribe(cwdCbs),
    onClipboard: subscribe(clipboardCbs),
    onNotify: subscribe(notifyCbs),
    onLink: subscribe(linkCbs),
    // The app intercepts tab shortcuts (new/close/cycle) here: returning
    // false swallows the key so xterm never forwards it to the shell.
    onKey: (cb) => term.attachCustomKeyEventHandler(cb),
    dispose: () => term.dispose(),
  };
}
