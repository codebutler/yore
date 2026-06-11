// js/apps/terminal/renderer-ghostty.js — the default Ghostty renderer. Wraps
// ghostty-web (Ghostty's VT100 parser compiled to WASM + a Canvas renderer) in
// the exact same byte-duplex interface as renderer-xterm.js, so the Terminal
// app and session are renderer-agnostic — only the "+" menu picks which one.
//
// vs xterm.js: ghostty-web parses with the same Zig VT engine as native
// Ghostty (better grapheme/RTL handling, OSC8 links, mouse text selection via
// navigator.clipboard). It does NOT render inline images — its Canvas draws
// text only, and libghostty's render-state API doesn't expose kitty/sixel
// image data — so Sixel/iTerm2/kitty graphics are unsupported on this renderer.
//
// Several escape features need wrapper help here that xterm.js does natively:
// ghostty-web only runs its OSC/title detection and convertEol for STRING input
// (we write bytes), and although its engine *tracks* the mouse/focus DECSET
// modes it never emits the reports — so this wrapper scans OSC out of the byte
// stream (§term-protocol.js) and synthesizes mouse/focus reports from getMode().
// OSC 8 hyperlink clicks need a vendor patch (it otherwise window.open()s a real
// browser tab) to route through onLink to the desktop — see onLinkActivate below.
//
// init() (idempotent, module-cached) compiles the inlined WASM once before any
// Terminal is constructed; the module is dynamically imported only when a
// Ghostty tab is opened, so it is paid for lazily on first launch.

import { init, Terminal, FitAddon } from "../../../vendor/ghostty/ghostty.mjs";
import {
  createOscScanner,
  pathFromOsc7,
  textFromOsc52,
  parseSimpleNotification,
  createKittyNotifications,
  encodeMouse,
  mouseTrackingMode,
} from "./term-protocol.js";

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
 *   onBell: (cb: () => void) => () => void,
 *   onCwd: (cb: (path: string) => void) => () => void,
 *   onClipboard: (cb: (text: string) => void) => () => void,
 *   onNotify: (cb: (n: { title?: string, body?: string }) => void) => () => void,
 *   onLink: (cb: (url: string) => void) => () => void,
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

  const dataCbs = new Set();
  const resizeCbs = new Set();
  const titleCbs = new Set();
  const bellCbs = new Set();
  const cwdCbs = new Set();
  const clipboardCbs = new Set();
  const notifyCbs = new Set();
  const linkCbs = new Set();
  const fire = (set, arg) => {
    for (const cb of set) cb(arg);
  };
  const emitData = (bytes) => fire(dataCbs, bytes);

  // OSC 8 hyperlinks (and ghostty's own bare-URL auto-detection). Upstream
  // ghostty-web hardcodes window.open on a link Ctrl/⌘-click, which would pop a
  // real browser tab; our vendor patch (vendor/patches/ghostty-web@<ver>.patch)
  // redirects activation to this per-terminal hook instead, so the click reaches
  // the desktop dispatcher (Surf / scheme apps) via onLink — matching the xterm
  // renderer's linkHandler. Without the patch this hook is simply never read and
  // ghostty falls back to window.open. (Resolving the OSC 8 URI at all needs the
  // ghostty-web prerelease pinned in vendor/package.json — stable 0.4.0 stubs
  // getHyperlinkUri to null, so only bare-URL auto-detection lit up there.)
  /** @type {any} */ (term).onLinkActivate = (uri) => fire(linkCbs, uri);

  // OSC handling. ghostty-web's own detector is string-only, so scan the byte
  // stream ourselves: 0/2 → tab title, 7 → cwd (new-tab-here), 52 → clipboard,
  // 9/777/99 → desktop notification. (OSC 8 hyperlink CLICKS are detected inside
  // ghostty-web's Zig engine; the vendor patch routes their activation to
  // onLinkActivate above → onLink, so they reach the desktop like on xterm.)
  // The bell comes from the scanner too — NOT term.onBell: ghostty-web fires
  // its bell event for any 0x07 anywhere in a write chunk, including the BEL
  // that terminates an OSC, so the shell's per-prompt title/cwd reports would
  // ring it constantly. The scanner knows OSC state and only reports real BELs.
  const kittyNotify = createKittyNotifications((n) => fire(notifyCbs, n));
  const scanOsc = createOscScanner(
    (code, payload) => {
      if (code === "0" || code === "2") fire(titleCbs, payload);
      else if (code === "7") fire(cwdCbs, pathFromOsc7(payload));
      else if (code === "52") {
        const text = textFromOsc52(payload);
        if (text != null) fire(clipboardCbs, text);
      } else if (code === "99") {
        // kitty: OSC 99 ; <metadata> ; <payload> — split off the metadata (the
        // outer scanner already stripped the leading "99;").
        const semi = payload.indexOf(";");
        kittyNotify(
          semi >= 0 ? payload.slice(0, semi) : "",
          semi >= 0 ? payload.slice(semi + 1) : "",
        );
      } else {
        const n = parseSimpleNotification(code, payload); // OSC 9 / 777
        if (n) fire(notifyCbs, n);
      }
    },
    () => fire(bellCbs, undefined),
  );

  term.onData((s) => emitData(enc.encode(s)));
  term.onResize(({ cols, rows }) => fire(resizeCbs, { cols, rows }));

  // ── Mouse + focus reporting ───────────────────────────────────────────────
  // The engine tracks the DECSET modes (getMode) but never sends the reports,
  // and its own mouse listeners do text selection. Attach capture-phase
  // listeners on the host so they preempt selection while a program has mouse
  // tracking on; pass through (do nothing) otherwise so selection still works.
  let host = null;
  let dragging = false;
  let heldButton = 0; // the button held during a drag (e.button is 0 on move)
  const cellFromEvent = (e) => {
    const canvas = host?.querySelector("canvas");
    const rect = (canvas ?? host).getBoundingClientRect();
    const cw = rect.width / term.cols || 1;
    const ch = rect.height / term.rows || 1;
    const col = Math.min(Math.max(Math.floor((e.clientX - rect.left) / cw) + 1, 1), term.cols);
    const row = Math.min(Math.max(Math.floor((e.clientY - rect.top) / ch) + 1, 1), term.rows);
    return { col, row };
  };
  const mods = (e) => ({ shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey });
  const reportMouse = (type, e, button) => {
    const { col, row } = cellFromEvent(e);
    emitData(encodeMouse({ type, button, col, row, ...mods(e), sgr: !!term.getMode(1006) }));
    e.preventDefault();
    e.stopImmediatePropagation(); // keep ghostty's selection handlers from firing
  };
  const onMouseDown = (e) => {
    if (!mouseTrackingMode((m) => term.getMode(m))) return;
    dragging = true;
    heldButton = e.button;
    reportMouse("down", e, e.button);
  };
  const onMouseMove = (e) => {
    const mode = mouseTrackingMode((m) => term.getMode(m));
    if (mode === 1003 || (mode === 1002 && dragging)) reportMouse("move", e, heldButton);
  };
  const onMouseUp = (e) => {
    if (!dragging) return;
    dragging = false;
    if (mouseTrackingMode((m) => term.getMode(m))) reportMouse("up", e, heldButton);
  };
  const onFocus = () => term.getMode(1004) && emitData(enc.encode("\x1b[I"));
  const onBlur = () => term.getMode(1004) && emitData(enc.encode("\x1b[O"));
  // Wheel → mouse report when tracking is on (else ghostty's own scroll/altscreen
  // mapping runs). Returning truthy tells ghostty we handled it.
  term.customWheelEventHandler = (e) => {
    if (!mouseTrackingMode((m) => term.getMode(m))) return false;
    const { col, row } = cellFromEvent(e);
    emitData(
      encodeMouse({
        type: "wheel",
        button: e.deltaY < 0 ? 64 : 65,
        col,
        row,
        ...mods(e),
        sgr: !!term.getMode(1006),
      }),
    );
    return true;
  };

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
      term.write(convertEol(bytes));
    },
    onData: subscribe(dataCbs),
    onResize: (cb) => {
      const wrap = ({ cols, rows }) => cb(cols, rows);
      resizeCbs.add(wrap);
      return () => resizeCbs.delete(wrap);
    },
    open: (el) => {
      host = el;
      term.open(el);
      el.addEventListener("mousedown", onMouseDown, true);
      el.addEventListener("mousemove", onMouseMove, true);
      document.addEventListener("mouseup", onMouseUp, true);
      el.addEventListener("focus", onFocus, true);
      el.addEventListener("blur", onBlur, true);
      safeFit();
    },
    fit: safeFit,
    cols: () => term.cols,
    rows: () => term.rows,
    focus: () => term.focus(),
    onTitle: subscribe(titleCbs),
    onBell: subscribe(bellCbs),
    onCwd: subscribe(cwdCbs),
    onClipboard: subscribe(clipboardCbs),
    onNotify: subscribe(notifyCbs),
    onLink: subscribe(linkCbs),
    // ghostty-web INVERTS xterm's custom-key-handler contract: a truthy
    // return means "swallow this key" (it preventDefaults + stops), whereas
    // xterm treats truthy as "keep processing". The app's handleKey uses the
    // xterm convention (true = pass through, false = swallow our shortcut), so
    // flip the result here — otherwise ghostty swallows every keystroke.
    onKey: (cb) => term.attachCustomKeyEventHandler((e) => !cb(e)),
    dispose: () => {
      document.removeEventListener("mouseup", onMouseUp, true);
      // Detach host listeners too: closing the window removes it from the
      // DOM AFTER the app disposes us, which fires a blur on the focused
      // terminal element — onBlur's term.getMode() would throw "Terminal
      // has been disposed".
      if (host) {
        host.removeEventListener("mousedown", onMouseDown, true);
        host.removeEventListener("mousemove", onMouseMove, true);
        host.removeEventListener("focus", onFocus, true);
        host.removeEventListener("blur", onBlur, true);
        host = null;
      }
      term.dispose();
    },
  };
}
