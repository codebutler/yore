// sdk/platform/renderer/dom/vendors/ghostty-terminal.ts — the default Ghostty renderer.
// Wraps ghostty-web (Ghostty's VT100 parser compiled to WASM + a Canvas
// renderer) in the exact same byte-duplex interface as xterm-terminal.ts, so
// the Terminal app and session are renderer-agnostic — only the "+" menu
// picks which one.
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
// stream (term-protocol.ts) and synthesizes mouse/focus reports from getMode().
// OSC 8 hyperlink clicks need a vendor patch (it otherwise window.open()s a real
// browser tab) to route through onLink to the desktop — see onLinkActivate below.
//
// init() (idempotent, module-cached) compiles the inlined WASM once before any
// Terminal is constructed; the module is dynamically imported only when a
// Ghostty tab is opened (via apps/terminal/renderer-ghostty.ts's re-export),
// so it is paid for lazily on first launch.
//
// PLATFORM VENDOR WRAPPER (#627 Phase 3 §5): relocated from
// apps/terminal/renderer-ghostty.ts — same rationale as xterm-terminal.ts's
// header. `createGhosttyRenderer()` returns the DOM-free `TerminalRenderer`
// contract (./term/renderer-types.ts): `open()` takes a platform `Host` and
// `onKey()` delivers `KeySample`s — never a raw `KeyboardEvent` upward. term-protocol.ts/term-colors.ts/
// term-marks.ts live in ./term/ (pure OSC/color/mark parsing, zero DOM) —
// hoisted out of apps/terminal/ so platform never imports upward into
// js/** (the check-platform-imports gate).
//
// Real `dom` lib (part of the strict `tsconfig.json` project like every other
// sdk/platform/ file): the vendored ghostty-web bundle
// (vendor/ghostty/ghostty.mjs) ships no types, so the `Terminal`/`FitAddon`
// constructors are cast ONCE at the import seam below to the structural
// `GhosttyTerminal`/`GhosttyFitAddon` shapes this file actually touches —
// everything past that seam is real TypeScript.

import {
  init,
  Terminal as TerminalCtorUntyped,
  FitAddon as FitAddonCtorUntyped,
} from "../../../../../vendor/ghostty/ghostty.mjs";
import {
  createOscScanner,
  pathFromOsc7,
  textFromOsc52,
  parseSimpleNotification,
  createKittyNotifications,
  encodeMouse,
  mouseTrackingMode,
} from "../../../vendors/term/term-protocol.ts";
import { ANSI_KEYS, createDynamicColors } from "../../../vendors/term/term-colors.ts";
import { MONO_FONT_STACK, TERMINAL_FONT_SIZE } from "../../../font-assets.ts";
import { createPromptMarks, parseOsc133 } from "../../../vendors/term/term-marks.ts";
import { currentTheme, onThemeChange } from "./terminal-theme.ts";
import { keySampleFrom, type KeySample } from "../dom.ts";
import type { TerminalRenderer, PromptMark } from "../../../vendors/term/renderer-types.ts";

const enc = new TextEncoder();

// ── Vendor seam: ghostty-web is an untyped bundle, so its two constructors
// are cast once here to the structural shape this file relies on. ──────────
type GhosttyTheme = Record<string, string | undefined>;
interface GhosttyDisposable {
  dispose(): void;
}
interface GhosttyBuffer {
  cursorY: number;
  type: string;
}
interface GhosttyCanvasRenderer {
  lastViewportY: number;
  rgbToCSS(r: number, g: number, b: number): string;
  setTheme(theme: GhosttyTheme): void;
  getMetrics(): { width: number; height: number };
  renderScrollbar(viewportY: number, scrollback: number, rows: number, opacity?: number): void;
  ctx: CanvasRenderingContext2D;
  canvas: HTMLCanvasElement;
  devicePixelRatio: number;
  theme: GhosttyTheme;
  __cbColorRemap?: boolean;
  __cbScrollbarFlush?: boolean;
}
interface GhosttyTerminal {
  cols: number;
  rows: number;
  options: { theme: GhosttyTheme };
  renderer?: GhosttyCanvasRenderer;
  buffer?: { active?: GhosttyBuffer };
  onLinkActivate?: (uri: string) => void;
  customWheelEventHandler?: (e: WheelEvent) => boolean;
  handleMouseDown(event: MouseEvent): void;
  processScrollbarDrag(event: MouseEvent): void;
  isDraggingScrollbar: boolean;
  scrollbarDragStart: number | null;
  scrollbarDragStartViewportY: number;
  viewportY: number;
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
  onScroll(cb: () => void): GhosttyDisposable;
}
interface GhosttyFitAddon {
  fit(): void;
  proposeDimensions(): { cols: number; rows: number } | undefined;
}

const SCROLLBAR_WIDTH = 8;

/** ghostty-web's FitAddon subtracts 15px for a classic layout scrollbar
 *  this renderer does not use — it paints an 8px overlay on the canvas. */
function hostCellFit(
  host: HTMLElement,
  metrics: { width: number; height: number },
): { cols: number; rows: number } {
  return {
    cols: Math.max(2, Math.floor(host.clientWidth / metrics.width)),
    rows: Math.max(1, Math.floor(host.clientHeight / metrics.height)),
  };
}

function fillHostCanvas(host: HTMLElement | null): void {
  const canvas = host?.querySelector("canvas");
  if (!canvas) return;
  canvas.style.width = "100%";
  canvas.style.height = "100%";
}

/** Paint the overlay scrollbar flush to the canvas edges. Upstream insets it
 *  4px on every side, which stacks on FitAddon's unused 15px gutter. */
function installScrollbarFlush(renderer: GhosttyCanvasRenderer): void {
  if (renderer.__cbScrollbarFlush) return;
  renderer.__cbScrollbarFlush = true;
  renderer.renderScrollbar = function renderScrollbarFlush(
    viewportY: number,
    scrollback: number,
    rows: number,
    opacity = 1,
  ): void {
    const ctx = this.ctx;
    const height = this.canvas.height / this.devicePixelRatio;
    const width = this.canvas.width / this.devicePixelRatio;
    const x = width - SCROLLBAR_WIDTH;
    ctx.clearRect(x, 0, SCROLLBAR_WIDTH, height);
    ctx.fillStyle = this.theme.background ?? "";
    ctx.fillRect(x, 0, SCROLLBAR_WIDTH, height);
    if (opacity <= 0 || scrollback === 0) return;
    const thumbH = Math.max(20, (rows / (scrollback + rows)) * height);
    const thumbY = (height - thumbH) * (1 - viewportY / scrollback);
    ctx.fillStyle = `rgba(128, 128, 128, ${0.1 * opacity})`;
    ctx.fillRect(x, 0, SCROLLBAR_WIDTH, height);
    ctx.fillStyle = `rgba(128, 128, 128, ${(viewportY > 0 ? 0.5 : 0.3) * opacity})`;
    ctx.fillRect(x, thumbY, SCROLLBAR_WIDTH, thumbH);
  };
}

function scrollbarHit(term: GhosttyTerminal, event: MouseEvent): boolean {
  const canvas = term.renderer?.canvas;
  if (!canvas || term.getScrollbackLength() === 0) return false;
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left;
  return x >= rect.width - SCROLLBAR_WIDTH && x <= rect.width;
}

function installScrollbarInput(term: GhosttyTerminal): void {
  const previousDown = term.handleMouseDown?.bind(term);
  term.handleMouseDown = (event) => {
    const canvas = term.renderer?.canvas;
    if (!canvas) {
      previousDown?.(event);
      return;
    }
    const scrollback = term.getScrollbackLength();
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const barLeft = rect.width - SCROLLBAR_WIDTH;
    if (scrollback === 0 || x < barLeft || x > rect.width) {
      previousDown?.(event);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    const thumbH = Math.max(20, (term.rows / (scrollback + term.rows)) * rect.height);
    const thumbY = (rect.height - thumbH) * (1 - term.viewportY / scrollback);
    if (y >= thumbY && y <= thumbY + thumbH) {
      term.isDraggingScrollbar = true;
      term.scrollbarDragStart = y;
      term.scrollbarDragStartViewportY = term.viewportY;
      canvas.style.userSelect = "none";
      canvas.style.setProperty("-webkit-user-select", "none");
      return;
    }
    const fraction = 1 - y / rect.height;
    term.scrollToLine(Math.max(0, Math.min(scrollback, Math.round(fraction * scrollback))));
  };
  term.processScrollbarDrag = (event) => {
    const canvas = term.renderer?.canvas;
    if (!canvas || term.scrollbarDragStart === null) return;
    const scrollback = term.getScrollbackLength();
    if (scrollback === 0) return;
    const rect = canvas.getBoundingClientRect();
    const delta = event.clientY - rect.top - term.scrollbarDragStart;
    const thumbH = Math.max(20, (term.rows / (scrollback + term.rows)) * rect.height);
    const travel = rect.height - thumbH;
    const lineDelta = travel === 0 ? 0 : Math.round((-delta / travel) * scrollback);
    term.scrollToLine(
      Math.max(0, Math.min(scrollback, term.scrollbarDragStartViewportY + lineDelta)),
    );
  };
}

interface GhosttyTerminalCtor {
  new (opts: {
    fontFamily: string;
    fontSize: number;
    cursorBlink: boolean;
    theme: GhosttyTheme;
    scrollback: number;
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

export async function createGhosttyRenderer(): Promise<TerminalRenderer> {
  await ensureInit();

  const initialTheme = currentTheme();
  const term = new Terminal({
    fontFamily: MONO_FONT_STACK,
    fontSize: TERMINAL_FONT_SIZE,
    cursorBlink: true,
    theme: initialTheme,
    scrollback: 2000,
  });

  // Dynamic colors (OSC 10/11/12, 4/104, 110-112). ghostty-vt.wasm drops
  // these outright (built without the allocator they need), so the wrapper
  // owns them: term-colors.ts tracks program overrides over the token-derived
  // base and answers queries. Applying needs two pieces, because the wasm
  // RGB-resolves every cell's colors against the CONSTRUCTION-time config —
  // there is no runtime config-update export, so resolved cells would keep
  // their old colors forever:
  //   1. term.renderer.setTheme(merged) — the row/canvas background, cursor,
  //      and selection colors the Canvas renderer reads live.
  //   2. a draw-time remap on the renderer's rgbToCSS: a resolved cell color
  //      equal to one of the construction theme's colors (default bg/fg or an
  //      ANSI-16 slot) is substituted with the current merged theme's color
  //      for that slot. (A cell SGR-set to the exact same RGB as a theme slot
  //      remaps too — accepted edge.)
  // plus a forced full redraw so every visible row repaints through the
  // remap. (§6.1 of docs/terminal.md.)
  let liveTheme: GhosttyTheme = initialTheme;
  const remapKeys = new Map<string, string>(); // "r,g,b" of the construction theme -> theme key
  for (const k of ["background", "foreground", ...ANSI_KEYS]) {
    const h = initialTheme[k];
    if (h) {
      const rgb = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(",");
      if (!remapKeys.has(rgb)) remapKeys.set(rgb, k);
    }
  }
  const installColorRemap = (r: GhosttyCanvasRenderer) => {
    if (r.__cbColorRemap) return;
    r.__cbColorRemap = true;
    const orig = r.rgbToCSS.bind(r);
    r.rgbToCSS = (R: number, G: number, B: number) => {
      const key = remapKeys.get(`${R},${G},${B}`);
      return (key && liveTheme[key]) || orig(R, G, B);
    };
  };
  const fullRedraw = () => {
    const r = term.renderer;
    if (r) r.lastViewportY = -1; // render loop treats a viewport delta as "redraw all"
  };
  const colors = createDynamicColors({
    getBase: currentTheme,
    apply: (theme: GhosttyTheme) => {
      liveTheme = theme;
      const r = term.renderer;
      if (r) {
        installColorRemap(r);
        r.setTheme(theme);
        fullRedraw();
      } else term.options.theme = theme; // before open(): plain option set
    },
    respond: (s: string) => emitData(enc.encode(s)),
  });
  // Desktop light/dark flip → re-merge program overrides over the new base.
  const offTheme = onThemeChange(() => colors.reapply());

  // OSC 133 prompt marks (FinalTerm/iTerm2 shell integration): the scanner
  // queues them during the chunk scan, and they resolve to buffer lines after
  // term.write() lands the same chunk — ghostty's write is synchronous, and
  // the shell emits 133;A immediately before the prompt text in the same
  // flush, so the post-write cursor row IS the prompt row.
  const marks = createPromptMarks();
  let pendingMarks: { kind: string; status?: number }[] = [];
  const flushMarks = () => {
    if (!pendingMarks.length) return;
    const queued = pendingMarks;
    pendingMarks = [];
    const buf = term.buffer?.active;
    if (!buf || buf.type === "alternate") return; // no marks on the alt screen
    for (const m of queued) {
      if (m.kind === "prompt") marks.prompt(term.getScrollbackLength() + buf.cursorY);
      else if (m.kind === "start") marks.commandStart();
      else marks.commandEnd(m.status ?? 0);
    }
  };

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
  const originalPropose = fit.proposeDimensions.bind(fit);
  fit.proposeDimensions = () => {
    const fallback = originalPropose();
    const renderer = term.renderer;
    if (!host || !renderer) return fallback;
    const metrics = renderer.getMetrics();
    if (!metrics?.width || !metrics.height) return fallback;
    return hostCellFit(host, metrics);
  };
  installScrollbarInput(term);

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

  // OSC 8 hyperlinks (and ghostty's own bare-URL auto-detection). Upstream
  // ghostty-web hardcodes window.open on a link Ctrl/⌘-click, which would pop a
  // real browser tab; our vendor patch (vendor/patches/ghostty-web@<ver>.patch)
  // redirects activation to this per-terminal hook instead, so the click reaches
  // the desktop dispatcher (Surf / scheme apps) via onLink — matching the xterm
  // renderer's linkHandler. Without the patch this hook is simply never read and
  // ghostty falls back to window.open. (Resolving the OSC 8 URI at all needs the
  // ghostty-web prerelease pinned in vendor/package.json — stable 0.4.0 stubs
  // getHyperlinkUri to null, so only bare-URL auto-detection lit up there.)
  term.onLinkActivate = (uri: string) => fire(linkCbs, uri);

  // OSC handling. ghostty-web's own detector is string-only, so scan the byte
  // stream ourselves: 0/2 → tab title, 7 → cwd (new-tab-here), 52 → clipboard,
  // 9/777/99 → desktop notification. (OSC 8 hyperlink CLICKS are detected inside
  // ghostty-web's Zig engine; the vendor patch routes their activation to
  // onLinkActivate above → onLink, so they reach the desktop like on xterm.)
  // The bell comes from the scanner too — NOT term.onBell: ghostty-web fires
  // its bell event for any 0x07 anywhere in a write chunk, including the BEL
  // that terminates an OSC, so the shell's per-prompt title/cwd reports would
  // ring it constantly. The scanner knows OSC state and only reports real BELs.
  const kittyNotify = createKittyNotifications((n: { title?: string; body?: string }) =>
    fire(notifyCbs, n),
  );
  const scanOsc = createOscScanner(
    (code: string, payload: string, terminator: string) => {
      if (colors.handle(code, payload, terminator)) return; // 10/11/12, 4/104, 110-112
      if (code === "133") {
        const m = parseOsc133(payload);
        if (m) pendingMarks.push(m); // resolved post-write (see flushMarks)
      } else if (code === "0" || code === "2") fire(titleCbs, payload);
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

  term.onData((s: string) => emitData(enc.encode(s)));
  term.onResize(({ cols, rows }: { cols: number; rows: number }) => {
    fillHostCanvas(host);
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
  const endScrollbarDrag = () => {
    if (!term.isDraggingScrollbar) return;
    term.isDraggingScrollbar = false;
    term.scrollbarDragStart = null;
    const canvas = term.renderer?.canvas;
    if (canvas) {
      canvas.style.userSelect = "";
      canvas.style.removeProperty("-webkit-user-select");
    }
  };
  const onMouseDown = (e: MouseEvent) => {
    if (scrollbarHit(term, e)) {
      term.handleMouseDown(e);
      return;
    }
    if (!mouseTrackingMode((m: number) => term.getMode(m))) return;
    dragging = true;
    heldButton = e.button;
    reportMouse("down", e, e.button);
  };
  const onMouseMove = (e: MouseEvent) => {
    if (term.isDraggingScrollbar) return;
    const mode = mouseTrackingMode((m: number) => term.getMode(m));
    if (mode === 1003 || (mode === 1002 && dragging)) reportMouse("move", e, heldButton);
  };
  const onDocumentMouseMove = (e: MouseEvent) => {
    if (term.isDraggingScrollbar) term.processScrollbarDrag(e);
  };
  const onMouseUp = (e: MouseEvent) => {
    if (term.isDraggingScrollbar) {
      endScrollbarDrag();
      return;
    }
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
    try {
      fit.fit();
    } catch {
      /* not yet laid out */
    }
    fillHostCanvas(host);
  };

  const subscribe =
    <T>(set: Set<(arg: T) => void>) =>
    (cb: (arg: T) => void) => (set.add(cb), () => set.delete(cb));

  return {
    write: (bytes: Uint8Array) => {
      if (bytes.length === 0) return; // ghostty's ring buffer faults on len-0 writes
      scanOsc(bytes);
      term.write(convertEol(bytes)); // synchronous — wasm parses before return
      flushMarks();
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
      term.open(el);
      if (term.renderer) installScrollbarFlush(term.renderer);
      el.addEventListener("mousedown", onMouseDown, true);
      el.addEventListener("mousemove", onMouseMove, true);
      document.addEventListener("mousemove", onDocumentMouseMove, true);
      document.addEventListener("mouseup", onMouseUp, true);
      el.addEventListener("focus", onFocus, true);
      el.addEventListener("blur", onBlur, true);
      safeFit();
    },
    rehost: (next: HTMLElement) => {
      if (!host) throw new Error("terminal is not open");
      host.removeEventListener("mousedown", onMouseDown, true);
      host.removeEventListener("mousemove", onMouseMove, true);
      host.removeEventListener("focus", onFocus, true);
      host.removeEventListener("blur", onBlur, true);
      while (host.firstChild) next.append(host.firstChild);
      host = next;
      host.addEventListener("mousedown", onMouseDown, true);
      host.addEventListener("mousemove", onMouseMove, true);
      host.addEventListener("focus", onFocus, true);
      host.addEventListener("blur", onBlur, true);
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
      offTheme();
      document.removeEventListener("mousemove", onDocumentMouseMove, true);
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
