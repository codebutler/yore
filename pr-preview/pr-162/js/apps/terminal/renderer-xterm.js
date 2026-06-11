// js/apps/terminal/renderer-xterm.js — the xterm.js renderer (the "+" menu's
// alternative to the default Ghostty one). Wraps xterm.js in the byte-duplex
// interface (write bytes in → glyphs; keys → bytes out; resize) that the
// Terminal app and session speak. renderer-ghostty.js implements the identical
// shape over ghostty-web, so nothing downstream changes between them.
//
// xterm.js handles most escape features natively — mouse reporting (DECSET
// 1000/1002/1003/1006), focus reporting (1004), synchronized output (2026),
// DECSCUSR cursor shape — emitting input reports through onData, which the app
// already forwards. So unlike the ghostty wrapper (which synthesizes those),
// this wrapper only surfaces the host-action OSCs (title, cwd, clipboard),
// hyperlink clicks, OSC 133 prompt marks (parser handler + registerMarker for
// exact, trim-tracked lines), and dynamic colors — the latter deliberately
// wrapper-owned (term-colors.js, shared with the ghostty wrapper) so both
// renderers behave identically; the parser-level registrations consume the
// color OSCs to keep xterm's native machinery from double-applying.

import { Terminal, FitAddon } from "../../../vendor/xterm/xterm.mjs";
import {
  createOscScanner,
  pathFromOsc7,
  textFromOsc52,
  parseSimpleNotification,
  createKittyNotifications,
} from "./term-protocol.js";
import { createDynamicColors } from "./term-colors.js";
import { parseOsc133 } from "./term-marks.js";
import { currentTheme, onThemeChange } from "./term-theme.js";

const enc = new TextEncoder();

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
 *   marks: () => { line: number, exit: number | undefined, running: boolean }[],
 *   onMarksChanged: (cb: () => void) => () => void,
 *   viewport: () => { top: number, rows: number, cellHeight: number },
 *   onViewportChange: (cb: () => void) => () => void,
 *   scrollToAbsLine: (line: number) => void,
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
    theme: currentTheme(),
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
  const emitData = (bytes) => {
    for (const cb of dataCbs) cb(bytes);
  };
  term.onData((s) => emitData(enc.encode(s)));
  term.onResize(({ cols, rows }) => {
    for (const cb of resizeCbs) cb(cols, rows);
  });

  // Dynamic colors (OSC 10/11/12, 4/104, 110-112). xterm.js applies the set
  // forms natively, but the wrapper owns them anyway so both renderers share
  // one behavior: term-colors.js layers program overrides over the
  // token-derived base (so a desktop light/dark flip re-applies cleanly) and
  // answers the `?` query forms with the requester's BEL/ST terminator —
  // which only the byte scanner below knows. The parser-level registrations
  // just CONSUME these OSCs (return true) so xterm's native machinery doesn't
  // double-apply or double-answer.
  const colors = createDynamicColors({
    getBase: currentTheme,
    apply: (theme) => {
      term.options.theme = theme;
    },
    respond: (s) => emitData(enc.encode(s)),
  });
  const offTheme = onThemeChange(() => colors.reapply());
  const parserDisposables = [];
  for (const code of [4, 10, 11, 12, 104, 110, 111, 112]) {
    parserDisposables.push(term.parser.registerOscHandler(code, () => true));
  }

  // OSC 133 prompt marks (shell integration): handled at the parser so the
  // mark lands on the exact line the cursor is on when the sequence is
  // parsed; term.registerMarker(0) tracks that line through scroll/trim
  // (disposing itself when the line leaves the scrollback).
  const markCbs = new Set();
  /** @type {{ marker: any, exit: number | undefined, running: boolean }[]} */
  let markRecs = [];
  const fireMarks = () => {
    for (const cb of markCbs) cb();
  };
  parserDisposables.push(
    term.parser.registerOscHandler(133, (data) => {
      const m = parseOsc133(data);
      if (!m) return true;
      if (m.kind === "prompt") {
        const marker = term.registerMarker(0); // undefined on the alt screen
        if (marker) {
          // A redrawn prompt replaces marks at/below the same line.
          markRecs = markRecs.filter((r) => !r.marker.isDisposed && r.marker.line < marker.line);
          markRecs.push({ marker, exit: undefined, running: false });
          if (markRecs.length > 500) markRecs = markRecs.slice(-500);
          marker.onDispose(() => {
            markRecs = markRecs.filter((r) => r.marker !== marker);
            fireMarks();
          });
        }
      } else {
        const last = markRecs[markRecs.length - 1];
        if (last) {
          if (m.kind === "start") last.running = true;
          else {
            last.exit = m.status;
            last.running = false;
          }
        }
      }
      fireMarks();
      return true;
    }),
  );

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
  const scanOsc = createOscScanner((code, payload, terminator) => {
    if (colors.handle(code, payload, terminator)) return; // 10/11/12, 4/104, 110-112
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

  let host = null;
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
      host = el;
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
    // OSC 133 prompt marks + the viewport geometry the gutter overlay needs.
    // marker.line and buffer.active.viewportY are both absolute buffer lines.
    marks: () =>
      markRecs
        .filter((r) => !r.marker.isDisposed && r.marker.line >= 0)
        .map((r) => ({ line: r.marker.line, exit: r.exit, running: r.running })),
    onMarksChanged: (cb) => (markCbs.add(cb), () => markCbs.delete(cb)),
    viewport: () => {
      const screenEl = host?.querySelector(".xterm-screen");
      const h = screenEl ? screenEl.getBoundingClientRect().height : 0;
      return {
        top: term.buffer.active.viewportY,
        rows: term.rows,
        cellHeight: term.rows ? h / term.rows : 0,
      };
    },
    onViewportChange: (cb) => {
      const d = term.onScroll(() => cb());
      return () => d.dispose();
    },
    scrollToAbsLine: (line) => term.scrollToLine(line),
    dispose: () => {
      offTheme();
      for (const d of parserDisposables) d.dispose();
      term.dispose();
    },
  };
}
