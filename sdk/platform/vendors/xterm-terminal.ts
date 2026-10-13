// DOM adapter for the vendored xterm.js bundle, selected only by the private
// yore.terminal.backend setting. Shared protocol, marks and search live in
// ../terminal/; xterm supplies parser positions, tracked lines and painting.
// Constructors are typed once at the untyped vendor import seam below.

import {
  Terminal as TerminalCtorUntyped,
  FitAddon as FitAddonCtorUntyped,
} from "../../../vendor/xterm/xterm.mjs";
import { createOscScanner, createTerminalProtocol } from "../terminal/term-protocol.ts";
import { createDynamicColors } from "../terminal/term-colors.ts";
import { MONO_FONT_STACK, TERMINAL_FONT_SIZE } from "../font-assets.ts";
import { currentTheme, onThemeChange } from "./terminal-theme.ts";
import { keySampleFrom, type KeySample } from "../renderer/dom/dom.ts";
import type { TerminalRenderer, PromptMark } from "./term/renderer-types.ts";

import {
  ScrollbackSearch,
  type SearchBuffer,
  type SearchResult,
} from "../terminal/scrollback-search.ts";

const enc = new TextEncoder();

// ── Vendor seam: xterm.js is an untyped bundle, so its two constructors are
// cast once here to the structural shape this file relies on. ─────────────
type XtermTheme = Record<string, string | undefined>;
interface XtermDisposable {
  dispose(): void;
}
interface XtermMarker {
  line: number;
  isDisposed: boolean;
  onDispose(cb: () => void): void;
  dispose(): void;
}
interface XtermBuffer extends SearchBuffer {
  viewportY: number;
}
interface XtermTerminal {
  cols: number;
  rows: number;
  options: { theme: XtermTheme };
  buffer: { active: XtermBuffer };
  parser: {
    registerOscHandler(code: number, handler: (data: string) => boolean): XtermDisposable;
  };
  loadAddon(addon: XtermFitAddon): void;
  onData(cb: (s: string) => void): void;
  onResize(cb: (e: { cols: number; rows: number }) => void): void;
  onTitleChange(cb: (title: string) => void): XtermDisposable;
  onBell(cb: () => void): XtermDisposable;
  onScroll(cb: () => void): XtermDisposable;
  registerMarker(line: number): XtermMarker | undefined;
  scrollToLine(n: number): void;
  select(column: number, row: number, length: number): void;
  clearSelection(): void;
  open(el: HTMLElement): void;
  write(bytes: Uint8Array, callback?: () => void): void;
  focus(): void;
  dispose(): void;
  attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean): void;
}
interface XtermFitAddon {
  fit(): void;
}
interface XtermTerminalCtor {
  new (opts: {
    fontFamily: string;
    fontSize: number;
    lineHeight: number;
    cursorBlink: boolean;
    convertEol: boolean;
    theme: XtermTheme;
    scrollback: number;
    linkHandler: { activate: (e: MouseEvent, uri: string) => void };
  }): XtermTerminal;
}
interface XtermFitAddonCtor {
  new (): XtermFitAddon;
}
const Terminal = TerminalCtorUntyped as unknown as XtermTerminalCtor;
const FitAddon = FitAddonCtorUntyped as unknown as XtermFitAddonCtor;

// A second, narrower constructor cast of the SAME untyped bundle export, for
// `createRawXtermTerminal()` below — its options shape (no theme/lineHeight/
// linkHandler) doesn't satisfy `XtermTerminalCtor`.
interface RawXtermTerminalCtor {
  new (opts: {
    fontFamily: string;
    fontSize: number;
    cursorBlink: boolean;
    convertEol: boolean;
    scrollback: number;
  }): XtermTerminal;
}
const RawTerminal = TerminalCtorUntyped as unknown as RawXtermTerminalCtor;

// xterm.css styles the `.xterm` DOM that `renderer.open()` creates inside the
// window's shadow root — crucially it hides the off-screen
// `.xterm-char-measure-element` (a row of measurement glyphs that renders as
// visible garbage without it). A toolkit window adopts only the base sheets,
// so this wrapper adopts xterm.css into the host's shadow root itself, once
// per root (WeakSet-guarded), the moment a tab actually opens with this
// renderer. Fetched directly (not through js/css-import.ts — sdk/platform/
// doesn't depend on js/, same posture as engine-host.ts's inlined
// TK_WINDOW_SEL); xterm.css has no relative `url(...)` references, so the
// general importCss url-rewriting isn't needed here.
let xtermCssPromise: Promise<CSSStyleSheet> | null = null;
function loadXtermCss(): Promise<CSSStyleSheet> {
  return (xtermCssPromise ??= (async () => {
    const url = new URL("../../../vendor/xterm/xterm.css", import.meta.url).href;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`xterm-terminal: xterm.css fetch failed (${res.status})`);
    const sheet = new CSSStyleSheet();
    await sheet.replace(await res.text());
    return sheet;
  })());
}
const xtermCssRoots = new WeakSet<Node>();
function ensureXtermCss(el: HTMLElement): void {
  loadXtermCss()
    .then((sheet) => {
      // Retained capabilities are realized before their root is appended to
      // the mount target. Resolve the native root only after the stylesheet
      // fetch settles; capturing getRootNode() above would retain the detached
      // host itself and silently miss the eventual document/shadow root.
      const rootNode = el.getRootNode();
      if (!(rootNode instanceof Document || rootNode instanceof ShadowRoot)) return;
      if (xtermCssRoots.has(rootNode)) return;
      xtermCssRoots.add(rootNode);
      if (!rootNode.adoptedStyleSheets.includes(sheet)) {
        rootNode.adoptedStyleSheets = [...rootNode.adoptedStyleSheets, sheet];
      }
    })
    .catch((error: unknown) => {
      console.warn("[xterm-terminal] could not adopt xterm.css:", error);
    });
}

/** A minimal xterm.js terminal — write/read/resize/focus/dispose only, no
 *  title/mark/color/notification machinery — for a caller that just wants a
 *  plain byte-duplex console (Machines' TinyEMU backend's virtio-console),
 *  not the full `TerminalRenderer` contract `createXtermRenderer()` builds
 *  for the Terminal app. Distinct options per caller (font size, convertEol,
 *  scrollback) rather than sharing `createXtermRenderer()`'s hardcoded ones. */
export interface RawXtermTerm {
  open(host: HTMLElement): void;
  rehost(host: HTMLElement): void;
  write(bytes: Uint8Array): void;
  onData(cb: (s: string) => void): void;
  onResize(cb: (cols: number, rows: number) => void): void;
  focus(): void;
  fit(): void;
  readonly cols: number;
  readonly rows: number;
  dispose(): void;
}

export interface RawXtermOpts {
  fontSize: number;
  cursorBlink: boolean;
  /** Convert bare `\n` to `\r\n` — off when the guest tty already emits CRLF. */
  convertEol: boolean;
  scrollback: number;
}

/** Construct a bare xterm.js terminal (Terminal + FitAddon only) — see
 *  `RawXtermTerm`. Adopts xterm.css into the host's root on `open()`, same
 *  as `createXtermRenderer()`. */
export function createRawXtermTerminal(opts: RawXtermOpts): RawXtermTerm {
  const term = new RawTerminal({
    fontFamily: MONO_FONT_STACK,
    fontSize: opts.fontSize,
    cursorBlink: opts.cursorBlink,
    convertEol: opts.convertEol,
    scrollback: opts.scrollback,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  let host: HTMLElement | null = null;
  const safeFit = () => {
    try {
      fit.fit();
    } catch {
      /* not yet laid out */
    }
  };
  return {
    open: (hostHandle: HTMLElement) => {
      const el = hostHandle;
      host = el;
      ensureXtermCss(el);
      term.open(el);
      safeFit();
    },
    rehost: (next: HTMLElement) => {
      if (!host) throw new Error("terminal is not open");
      ensureXtermCss(next);
      while (host.firstChild) next.append(host.firstChild);
      host = next;
      safeFit();
    },
    write: (bytes: Uint8Array) => term.write(bytes),
    onData: (cb: (s: string) => void) => term.onData(cb),
    onResize: (cb: (cols: number, rows: number) => void) =>
      term.onResize(({ cols, rows }: { cols: number; rows: number }) => cb(cols, rows)),
    focus: () => term.focus(),
    fit: safeFit,
    get cols() {
      return term.cols;
    },
    get rows() {
      return term.rows;
    },
    dispose: () => term.dispose(),
  };
}

export function createXtermRenderer(cursorBlink = true): TerminalRenderer {
  const linkCbs = new Set<(url: string) => void>();
  const term = new Terminal({
    fontFamily: MONO_FONT_STACK,
    fontSize: TERMINAL_FONT_SIZE,
    lineHeight: 1.0,
    cursorBlink,
    // coreutils + the shell emit bare \n; convert to \r\n so lines don't
    // staircase (the v1 session doesn't run output through the pty's ONLCR).
    convertEol: true,
    theme: currentTheme(),
    scrollback: 2000,
    // OSC 8 hyperlinks → the desktop URL dispatcher (Surf / scheme apps),
    // instead of a real browser tab. Ctrl/⌘-click activates, matching terminals.
    linkHandler: {
      activate: (e: MouseEvent, uri: string) => {
        if (e.ctrlKey || e.metaKey || e.type === "click") for (const cb of linkCbs) cb(uri);
      },
    },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);

  const searchCbs = new Set<(result: SearchResult) => void>();
  const search = new ScrollbackSearch({
    buffer: () => term.buffer.active,
    cols: () => term.cols,
    top: () => term.buffer.active.viewportY,
    select: (match) => term.select(match.column, match.row, match.length),
    clear: () => term.clearSelection(),
    reveal: (row) => term.scrollToLine(row),
    result: (result) => {
      for (const cb of searchCbs) cb(result);
    },
  });

  const dataCbs = new Set<(b: Uint8Array) => void>();
  const resizeCbs = new Set<(cols: number, rows: number) => void>();
  const emitData = (bytes: Uint8Array) => {
    for (const cb of dataCbs) cb(bytes);
  };
  term.onData((s: string) => emitData(enc.encode(s)));
  term.onResize(({ cols, rows }: { cols: number; rows: number }) => {
    search.invalidate();
    for (const cb of resizeCbs) cb(cols, rows);
  });

  // Dynamic colors (OSC 10/11/12, 4/104, 110-112). xterm.js applies the set
  // forms natively, but the wrapper owns them anyway so both renderers share
  // one behavior: term-colors.ts layers program overrides over the
  // token-derived base (so a desktop light/dark flip re-applies cleanly) and
  // answers the `?` query forms with the requester's BEL/ST terminator —
  // which only the byte scanner below knows. The parser-level registrations
  // just CONSUME these OSCs (return true) so xterm's native machinery doesn't
  // double-apply or double-answer.
  const colors = createDynamicColors({
    getBase: currentTheme,
    apply: (theme: XtermTheme) => {
      term.options.theme = theme;
    },
    respond: (s: string) => emitData(enc.encode(s)),
  });
  const offTheme = onThemeChange(() => colors.reapply());
  const parserDisposables: XtermDisposable[] = [];
  for (const code of [4, 10, 11, 12, 104, 110, 111, 112]) {
    parserDisposables.push(term.parser.registerOscHandler(code, () => true));
  }

  const titleCbs = new Set<(title: string) => void>();
  const bellCbs = new Set<() => void>();
  const cwdCbs = new Set<(path: string) => void>();
  const clipboardCbs = new Set<(text: string) => void>();
  const notifyCbs = new Set<(n: { title?: string; body?: string }) => void>();
  const anchors = new Map<number, XtermMarker>();
  const protocol = createTerminalProtocol({
    title: (text) => {
      for (const cb of titleCbs) cb(text);
    },
    cwd: (path) => {
      for (const cb of cwdCbs) cb(path);
    },
    clipboard: (text) => {
      for (const cb of clipboardCbs) cb(text);
    },
    notify: (notification) => {
      for (const cb of notifyCbs) cb(notification);
    },
    bell: () => {
      for (const cb of bellCbs) cb();
    },
    prompt: () => {
      syncMarks();
      const marker = term.registerMarker(0); // absent on the alternate screen
      if (!marker) return null;
      return {
        line: marker.line,
        track: (id) => {
          anchors.set(id, marker);
          marker.onDispose(() => {
            anchors.delete(id);
            protocol.marks.relocate([{ id, line: null }]);
          });
          const retained = new Set(protocol.marks.ids());
          for (const [key, anchor] of anchors) if (!retained.has(key)) anchor.dispose();
        },
      };
    },
  });
  // Marker identity stays inside this adapter. Shared policy sees only its
  // own IDs and closed position observations, including reflow and trim.
  function syncMarks() {
    protocol.marks.relocate(
      [...anchors].map(([id, marker]) => ({
        id,
        line: marker.isDisposed ? null : marker.line,
      })),
    );
  }
  parserDisposables.push(term.onScroll(syncMarks));
  for (const code of [0, 2, 7, 9, 52, 99, 133, 777]) {
    parserDisposables.push(
      term.parser.registerOscHandler(code, (payload) => {
        protocol.osc(String(code), payload);
        return true;
      }),
    );
  }
  parserDisposables.push(term.onBell(protocol.bell));
  // Only color replies need the original BEL/ST terminator; host OSCs are
  // handled once, at the VT parser position, above.
  const scanOsc = createOscScanner((code, payload, terminator) => {
    colors.handle(code, payload, terminator);
  });

  let host: HTMLElement | null = null;
  const safeFit = () => {
    try {
      fit.fit();
    } catch {
      /* not yet laid out */
    }
  };

  const subscribe =
    <T>(set: Set<(arg: T) => void>) =>
    (cb: (arg: T) => void) => (set.add(cb), () => set.delete(cb));

  return {
    write: (bytes: Uint8Array) => {
      scanOsc(bytes);
      term.write(bytes, () => {
        syncMarks();
        search.invalidate();
      });
    },
    onData: subscribe(dataCbs),
    onResize: (cb: (cols: number, rows: number) => void) => {
      resizeCbs.add(cb);
      return () => resizeCbs.delete(cb);
    },
    open: (hostHandle: HTMLElement) => {
      const el = hostHandle;
      host = el;
      ensureXtermCss(el);
      term.open(el);
      safeFit();
    },
    rehost: (next: HTMLElement) => {
      if (!host) throw new Error("terminal is not open");
      ensureXtermCss(next);
      while (host.firstChild) next.append(host.firstChild);
      host = next;
      safeFit();
    },
    fit: safeFit,
    cols: () => term.cols,
    rows: () => term.rows,
    focus: () => term.focus(),
    onTitle: subscribe(titleCbs),
    onBell: subscribe(bellCbs),
    search: (query, direction) => search.search(query, direction),
    onSearchChange: subscribe(searchCbs),
    onCwd: subscribe(cwdCbs),
    onClipboard: subscribe(clipboardCbs),
    onNotify: subscribe(notifyCbs),
    onLink: subscribe(linkCbs),
    // The app intercepts tab shortcuts (new/close/cycle) here: returning
    // false swallows the key so xterm never forwards it to the shell.
    onKey: (cb: (k: KeySample) => boolean) =>
      term.attachCustomKeyEventHandler((e) =>
        cb(keySampleFrom(e, e.type === "keyup" ? "up" : "down")),
      ),
    // OSC 133 prompt marks + the viewport geometry the gutter overlay needs.
    // marker.line and buffer.active.viewportY are both absolute buffer lines.
    marks: (): PromptMark[] => {
      syncMarks();
      return protocol.marks.list();
    },
    onMarksChanged: (cb: () => void) => protocol.marks.onChange(cb),
    viewport: () => {
      const screenEl = host?.querySelector<HTMLElement>(".xterm-screen");
      const h = screenEl ? screenEl.getBoundingClientRect().height : 0;
      return {
        top: term.buffer.active.viewportY,
        rows: term.rows,
        cellHeight: term.rows ? h / term.rows : 0,
      };
    },
    onViewportChange: (cb: () => void) => {
      const d = term.onScroll(() => cb());
      return () => d.dispose();
    },
    scrollToAbsLine: (line: number) => term.scrollToLine(line),
    dispose: () => {
      search.dispose();
      offTheme();
      for (const d of parserDisposables) d.dispose();
      for (const marker of anchors.values()) marker.dispose();
      anchors.clear();
      term.dispose();
    },
  };
}
