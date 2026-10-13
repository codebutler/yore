// DOM adapter for the source-built ghostty-web bundle. The bundle owns VT,
// input and painting for now; shared protocol, marks and search live outside
// vendors in ../terminal/. The app never chooses or holds a vendor.
// Ghostty tracks DEC modes but needs mouse/focus byte reports here.
// Constructors are typed once at the untyped vendor import seam below.

import {
  init,
  Terminal as TerminalCtorUntyped,
  FitAddon as FitAddonCtorUntyped,
} from "../../../vendor/ghostty/ghostty.mjs";
import {
  createProtocolWriter,
  createTerminalProtocol,
  encodeMouse,
  mouseTrackingMode,
} from "../terminal/term-protocol.ts";
import { MONO_FONT_STACK, TERMINAL_FONT_SIZE } from "../font-assets.ts";
import { currentTheme, onThemeChange } from "./terminal-theme.ts";
import { keySampleFrom, type KeySample } from "../renderer/dom/dom.ts";
import type { TerminalRenderer, PromptMark } from "./term/renderer-types.ts";
import { ScrollbackViewport } from "./term/scrollback-viewport.ts";
import { watchSelectionPaint } from "./term/selection-debug.ts";

import {
  ScrollbackSearch,
  type SearchBuffer,
  type SearchResult,
} from "../terminal/scrollback-search.ts";

const enc = new TextEncoder();

// ── Vendor seam: ghostty-web is an untyped bundle, so its two constructors
// are cast once here to the structural shape this file relies on. ──────────
type GhosttyTheme = Record<string, string | undefined>;
interface GhosttyDisposable {
  dispose(): void;
}
interface GhosttyBuffer extends SearchBuffer {
  cursorY: number;
  type: string;
}
interface GhosttyCanvasRenderer {
  getMetrics(): { width: number; height: number };
}
interface GhosttyTerminal {
  cols: number;
  rows: number;
  options: { theme: GhosttyTheme };
  renderer?: GhosttyCanvasRenderer;
  wasmTerm?: { getColors(): { background: { r: number; g: number; b: number } } };
  buffer?: { active?: GhosttyBuffer };
  onLinkActivate?: (uri: string) => void;
  customWheelEventHandler?: (e: WheelEvent) => boolean;
  loadAddon(addon: GhosttyFitAddon): void;
  onData(cb: (s: string) => void): void;
  onResize(cb: (e: { cols: number; rows: number }) => void): void;
  open(el: HTMLElement): void;
  write(bytes: Uint8Array): void;
  focus(): void;
  dispose(): void;
  getMode(mode: number): boolean;
  attachCustomKeyEventHandler(fn: (e: KeyboardEvent) => boolean): void;
  getScrollbackLength(): number;
  getViewportY(): number;
  scrollToLine(n: number): void;
  select(column: number, row: number, length: number): void;
  clearSelection(): void;
  onScroll(cb: () => void): GhosttyDisposable;
  onRender(cb: () => void): GhosttyDisposable;
}
interface GhosttyFitAddon {
  fit(): void;
  proposeDimensions(): { cols: number; rows: number } | undefined;
}

/** Fit the terminal surface's client area; the native scroll container has
 *  already reserved the shared scrollbar gutter. */
function hostCellFit(
  host: HTMLElement,
  metrics: { width: number; height: number },
): { cols: number; rows: number } {
  return {
    cols: Math.max(2, Math.floor(host.clientWidth / metrics.width)),
    rows: Math.max(1, Math.floor(host.clientHeight / metrics.height)),
  };
}

interface GhosttyTerminalCtor {
  new (opts: {
    fontFamily: string;
    fontSize: number;
    cursorBlink: boolean;
    theme: GhosttyTheme;
    scrollback: number;
    scrollbar: boolean;
    preserveScrollOnWrite: boolean;
  }): GhosttyTerminal;
}
interface GhosttyFitAddonCtor {
  new (): GhosttyFitAddon;
}
const Terminal = TerminalCtorUntyped as unknown as GhosttyTerminalCtor;
const FitAddon = FitAddonCtorUntyped as unknown as GhosttyFitAddonCtor;

let initPromise: Promise<void> | null = null;
function ensureInit(): Promise<void> {
  return (initPromise ||= init());
}

export async function createGhosttyRenderer(cursorBlink = true): Promise<TerminalRenderer> {
  await ensureInit();

  const initialTheme = currentTheme();
  const term = new Terminal({
    fontFamily: MONO_FONT_STACK,
    fontSize: TERMINAL_FONT_SIZE,
    cursorBlink,
    theme: initialTheme,
    scrollback: 2000,
    scrollbar: false,
    preserveScrollOnWrite: true,
  });

  // Native libghostty owns OSC colors and query replies. Updating defaults
  // preserves program overrides; the canvas reads resolved render-state colors.
  const offTheme = onThemeChange(() => {
    term.options.theme = currentTheme();
  });

  // The v1 session emits bare \n (no ONLCR through the pty), which staircases
  // unless converted to \r\n. ghostty-web HAS a convertEol option, but it only
  // fires for string input — we write raw bytes, so it's a no-op for us. Do the
  // CR insertion on the byte stream ourselves: prepend \r to any \n not already
  // preceded by \r (prevByte tracks the boundary so a \r\n split across two
  // write() chunks isn't doubled). Bytes (not a decoded string) so ghostty's
  // WASM parser keeps doing the UTF-8 stream-decoding.
  let prevByte = 0;
  function convertEol(bytes: Uint8Array): Uint8Array {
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
  let host: HTMLElement | null = null;
  let scrollback: ScrollbackViewport | null = null;
  const offScroll = term.onScroll(() => scrollback?.sync());
  // Whole-cell fitting leaves a small right/bottom remainder. Paint that space
  // with the engine's resolved background instead of scaling the text canvas.
  const syncBackground = () => {
    const background = term.wasmTerm?.getColors().background;
    if (!scrollback || !background) return;
    const color = `rgb(${background.r}, ${background.g}, ${background.b})`;
    if (scrollback.surface.style.backgroundColor !== color) {
      scrollback.surface.style.backgroundColor = color;
    }
  };
  const offBackground = term.onRender(syncBackground);
  const originalPropose = fit.proposeDimensions.bind(fit);
  fit.proposeDimensions = () => {
    const fallback = originalPropose();
    const renderer = term.renderer;
    if (!scrollback || !renderer) return fallback;
    const metrics = renderer.getMetrics();
    if (!metrics?.width || !metrics.height) return fallback;
    return hostCellFit(scrollback.surface, metrics);
  };

  let offSelectionDebug = () => {};
  const searchCbs = new Set<(result: SearchResult) => void>();
  const search = new ScrollbackSearch({
    buffer: () => term.buffer?.active ?? { length: 0, getLine: () => undefined },
    cols: () => term.cols,
    top: () => term.getScrollbackLength() - term.getViewportY(),
    select: (match) => term.select(match.column, match.row, match.length),
    clear: () => term.clearSelection(),
    reveal: (row) => term.scrollToLine(Math.max(0, term.getScrollbackLength() - row)),
    result: (result) => {
      for (const cb of searchCbs) cb(result);
    },
  });

  const dataCbs = new Set<(b: Uint8Array) => void>();
  const resizeCbs = new Set<(e: { cols: number; rows: number }) => void>();
  const titleCbs = new Set<(title: string) => void>();
  const bellCbs = new Set<() => void>();
  const cwdCbs = new Set<(path: string) => void>();
  const clipboardCbs = new Set<(text: string) => void>();
  const notifyCbs = new Set<(n: { title?: string; body?: string }) => void>();
  const linkCbs = new Set<(url: string) => void>();
  const fire = <T>(set: Set<(arg: T) => void>, arg: T) => {
    for (const cb of set) cb(arg);
  };
  const emitData = (bytes: Uint8Array) => fire(dataCbs, bytes);

  // The source-built bridge routes both OSC 8 and detected URL clicks through
  // this hook so links reach the desktop dispatcher instead of a browser tab.
  term.onLinkActivate = (uri: string) => fire(linkCbs, uri);

  const protocol = createTerminalProtocol({
    title: (text) => fire(titleCbs, text),
    cwd: (path) => fire(cwdCbs, path),
    clipboard: (text) => fire(clipboardCbs, text),
    notify: (notification) => fire(notifyCbs, notification),
    bell: () => fire(bellCbs, undefined),
    prompt: () => {
      const buffer = term.buffer?.active;
      return !buffer || buffer.type === "alternate"
        ? null
        : { line: term.getScrollbackLength() + buffer.cursorY };
    },
  });
  const marks = protocol.marks;
  const write = createProtocolWriter((bytes) => term.write(convertEol(bytes)), protocol);

  term.onData((s: string) => emitData(enc.encode(s)));
  term.onResize(({ cols, rows }: { cols: number; rows: number }) => {
    search.invalidate();
    fire(resizeCbs, { cols, rows });
  });

  // ── Mouse + focus reporting ───────────────────────────────────────────────
  // The engine tracks the DECSET modes (getMode) but never sends the reports,
  // and its own mouse listeners do text selection. Attach capture-phase
  // listeners on the host so they preempt selection while a program has mouse
  // tracking on; pass through (do nothing) otherwise so selection still works.
  let dragging = false;
  let heldButton = 0; // the button held during a drag (e.button is 0 on move)
  const cellFromEvent = (e: MouseEvent) => {
    const canvas = host?.querySelector("canvas");
    const rect = (canvas ?? host)?.getBoundingClientRect();
    const cw = (rect?.width ?? 0) / term.cols || 1;
    const ch = (rect?.height ?? 0) / term.rows || 1;
    const col = Math.min(
      Math.max(Math.floor((e.clientX - (rect?.left ?? 0)) / cw) + 1, 1),
      term.cols,
    );
    const row = Math.min(
      Math.max(Math.floor((e.clientY - (rect?.top ?? 0)) / ch) + 1, 1),
      term.rows,
    );
    return { col, row };
  };
  const mods = (e: MouseEvent) => ({ shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey });
  const reportMouse = (type: "down" | "up" | "move" | "wheel", e: MouseEvent, button: number) => {
    const { col, row } = cellFromEvent(e);
    emitData(encodeMouse({ type, button, col, row, ...mods(e), sgr: !!term.getMode(1006) }));
    e.preventDefault();
    e.stopImmediatePropagation(); // keep ghostty's selection handlers from firing
  };
  const onMouseDown = (e: MouseEvent) => {
    if (!mouseTrackingMode((m: number) => term.getMode(m))) return;
    dragging = true;
    heldButton = e.button;
    reportMouse("down", e, e.button);
  };
  const onMouseMove = (e: MouseEvent) => {
    const mode = mouseTrackingMode((m: number) => term.getMode(m));
    if (mode === 1003 || (mode === 1002 && dragging)) reportMouse("move", e, heldButton);
  };
  const onMouseUp = (e: MouseEvent) => {
    if (!dragging) return;
    dragging = false;
    if (mouseTrackingMode((m: number) => term.getMode(m))) reportMouse("up", e, heldButton);
  };
  const onFocus = () => term.getMode(1004) && emitData(enc.encode("\x1b[I"));
  const onBlur = () => term.getMode(1004) && emitData(enc.encode("\x1b[O"));
  // Wheel → mouse report when tracking is on (else ghostty's own scroll/altscreen
  // mapping runs). Returning truthy tells ghostty we handled it.
  term.customWheelEventHandler = (e: WheelEvent): boolean => {
    if (!mouseTrackingMode((m: number) => term.getMode(m))) return false;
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
    if (!host?.clientWidth || !host.clientHeight) return;
    scrollback?.layout();
    try {
      fit.fit();
    } catch {
      /* not yet laid out */
    }
    scrollback?.sync();
  };

  const subscribe =
    <T>(set: Set<(arg: T) => void>) =>
    (cb: (arg: T) => void) => (set.add(cb), () => set.delete(cb));

  return {
    write: (bytes: Uint8Array) => {
      if (bytes.length === 0) return; // ghostty's ring buffer faults on len-0 writes
      write(bytes);
      search.invalidate();
      scrollback?.sync();
    },
    onData: subscribe(dataCbs),
    onResize: (cb: (cols: number, rows: number) => void) => {
      const wrap = ({ cols, rows }: { cols: number; rows: number }) => cb(cols, rows);
      resizeCbs.add(wrap);
      return () => resizeCbs.delete(wrap);
    },
    open: (hostHandle: HTMLElement) => {
      const el = hostHandle;
      host = el;
      scrollback = new ScrollbackViewport(
        () => {
          const maxTop = term.getScrollbackLength();
          return {
            top: maxTop - term.getViewportY(),
            maxTop,
            cellHeight: term.renderer?.getMetrics().height ?? 0,
          };
        },
        (top) => term.scrollToLine(term.getScrollbackLength() - top),
      );
      el.append(scrollback.element);
      scrollback.layout();
      term.open(scrollback.surface);
      syncBackground();
      offSelectionDebug = watchSelectionPaint(scrollback.surface, (cb) => term.onRender(cb));
      // Listen only on the terminal surface: native scrollbar clicks must
      // never become DEC mouse reports or terminal selection gestures.
      scrollback.surface.addEventListener("mousedown", onMouseDown, true);
      scrollback.surface.addEventListener("mousemove", onMouseMove, true);
      document.addEventListener("mouseup", onMouseUp, true);
      scrollback.surface.addEventListener("focus", onFocus, true);
      scrollback.surface.addEventListener("blur", onBlur, true);
      safeFit();
    },
    rehost: (next: HTMLElement) => {
      if (!host) throw new Error("terminal is not open");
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
    // ghostty-web INVERTS xterm's custom-key-handler contract: a truthy
    // return means "swallow this key" (it preventDefaults + stops), whereas
    // xterm treats truthy as "keep processing". The app's handleKey uses the
    // xterm convention (true = pass through, false = swallow our shortcut), so
    // flip the result here — otherwise ghostty swallows every keystroke.
    onKey: (cb: (k: KeySample) => boolean) =>
      term.attachCustomKeyEventHandler(
        (e) => !cb(keySampleFrom(e, e.type === "keyup" ? "up" : "down")),
      ),
    // OSC 133 prompt marks + the viewport geometry the gutter overlay needs.
    // Lines are absolute buffer coordinates (scrollback + screen row);
    // ghostty's viewportY counts UP from the live bottom, so the top visible
    // line is scrollbackLength - viewportY.
    marks: (): PromptMark[] => marks.list(),
    onMarksChanged: (cb: () => void) => marks.onChange(cb),
    viewport: () => {
      const canvas = host?.querySelector("canvas");
      const h = canvas ? canvas.getBoundingClientRect().height : 0;
      return {
        top: term.getScrollbackLength() - term.getViewportY(),
        rows: term.rows,
        cellHeight: term.rows ? h / term.rows : 0,
      };
    },
    onViewportChange: (cb: () => void) => {
      const d = term.onScroll(() => cb());
      return () => d.dispose();
    },
    scrollToAbsLine: (line: number) => {
      const sb = term.getScrollbackLength();
      term.scrollToLine(Math.max(0, Math.min(sb, sb - line)));
    },
    dispose: () => {
      search.dispose();
      offSelectionDebug();
      offTheme();
      offScroll.dispose();
      offBackground.dispose();
      document.removeEventListener("mouseup", onMouseUp, true);
      // Detach host listeners too: closing the window removes it from the
      // DOM AFTER the app disposes us, which fires a blur on the focused
      // terminal element — onBlur's term.getMode() would throw "Terminal
      // has been disposed".
      if (scrollback) {
        scrollback.surface.removeEventListener("mousedown", onMouseDown, true);
        scrollback.surface.removeEventListener("mousemove", onMouseMove, true);
        scrollback.surface.removeEventListener("focus", onFocus, true);
        scrollback.surface.removeEventListener("blur", onBlur, true);
      }
      term.dispose();
      scrollback?.dispose();
      scrollback = null;
      host = null;
    },
  };
}
