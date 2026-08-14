// terminal-window.ts — the driver for a Terminal window. The toolkit view
// (view.ts) builds the tab strip + "+" button as widgets and hands this file
// the ONE empty panes-host element (via Widget.hostEl); this file owns the
// per-tab renderer lifecycle, the WASI shell sessions, keyboard shortcuts,
// the OSC-133 prompt-mark gutter, and the visual bell. The renderer
// implementations (xterm.js / Ghostty) and everything genuinely DOM-typed —
// element creation, WebGL/Canvas, mouse/keyboard listeners — live in the
// two vendor wrappers under sdk/platform/vendors/ behind the DOM-free
// `TerminalRenderer` contract (renderer-types.ts); this file never touches
// the DOM directly. Same seam as cam/machines, but the irreducibly-DOM half
// moved one layer further down, into platform, since xterm/Ghostty are
// themselves vendored DOM surfaces (#627 Phase 3 §5).
//
// DOM-FREE (#627 Phase 3 §5): checked with the no-DOM lib by
// tsconfig.nodom.json. The panes host arrives as an opaque `unknown` and is
// never unwrapped here — new panes mount via `mountHostChild`, the resize
// watch via `observeHostSize`, the refocus-on-click watch via
// `onHostPointerDown` (all sdk/platform/dom.ts seams that keep the
// unknown→El cast inside platform). Tab/gutter/bell markup is built with
// `createEl`/`El`; renderer keyboard shortcuts arrive as `KeySample`s. The
// renderers + shell sessions + term-* modules stay untouched .js/.ts behind
// this boundary (typed structurally at the seam below).

import { signal } from "../../../sdk/gui/reactive.ts";
import { loadAppModule } from "../../app-registry.ts";
import { dispatchUrl, isInternalUrl } from "../../url-schemes.ts";
import { notify } from "../../notify.ts";
import { beep } from "../../audio.ts";
import { tooltip } from "../../tooltip.ts";
import {
  createEl,
  mountHostChild,
  observeHostSize,
  onHostPointerDown,
  type El,
  type KeySample,
} from "../../../sdk/platform/dom.ts";
import { createXtermRenderer } from "./renderer-xterm.ts";
import { openSession } from "./session.ts";
import { openShSession } from "../../ash/sh-session.ts";
import { providerById } from "./terminal-model.ts";
import type { TerminalStore, TerminalTab } from "./store.ts";
import type { TerminalRenderer as Renderer } from "../../../sdk/platform/vendors/term/renderer-types.ts";

const enc = new TextEncoder();

// Structural seam type for the .js shell session (session.js / sh-session.js
// are checkJs:false). The renderer duplex is the shared, fully-typed
// TerminalRenderer contract (renderer-types.ts) both renderer vendor
// wrappers implement — no cast needed at the makeRenderer() seam below.
interface ShellSession {
  kill(): void;
  write(bytes: Uint8Array): void;
  onData(fn: (bytes: Uint8Array) => void): void;
  resize(cols: number, rows: number): void;
}
interface OpenerOpts {
  winsize: { cols: number; rows: number };
  cwd?: string;
  /** System pubkey of the peer for `remote` sessions. */
  peer?: string;
}

// Session providers — each opens a tab's "shell". The Linux provider reaches the
// Linux app's published openConsole() intent via loadAppModule (network-service
// auto-connect pattern — NOT a cross-app import).
async function openRemoteTab(opts: OpenerOpts): Promise<ShellSession> {
  const { openRemoteSession } = await import("../../shell-server/p2p-client.ts");
  if (!opts.peer) throw new Error("remote: peer pubkey required");
  return openRemoteSession({ pubkey: opts.peer, winsize: opts.winsize });
}

const OPENERS: Record<string, (opts: OpenerOpts) => Promise<ShellSession>> = {
  ash: openShSession,
  js: openSession,
  linux: async () => (await loadAppModule("linux")).openConsole?.(),
  remote: openRemoteTab,
} as unknown as Record<string, (opts: OpenerOpts) => Promise<ShellSession>>;

// Ghostty (default) compiles its ~0.6 MB WASM lazily on first use; xterm.js is
// bundled + synchronous. Both expose the identical renderer duplex.
async function makeRenderer(kind: string): Promise<Renderer> {
  if (kind === "ghostty") {
    const { createGhosttyRenderer } = await import("./renderer-ghostty.ts");
    return createGhosttyRenderer();
  }
  return createXtermRenderer();
}

// An OSC 8 hyperlink click → the desktop, never a real browser tab.
async function openTerminalLink(url: string): Promise<void> {
  if (!url) return;
  if (isInternalUrl(url)) {
    dispatchUrl(url);
    return;
  }
  if (/^https?:\/\//i.test(url)) {
    const surf = (await loadAppModule("surf")) as { show?: (o: { url: string }) => Promise<void> };
    await surf.show?.({ url });
  }
}

export interface TerminalDriverCallbacks {
  /** The last tab closed — close the whole window (index.ts owns the win). */
  onEmpty(): void;
}

export interface NewTabOpts {
  renderer?: string;
  shell?: string;
  cwd?: string;
  /** Peer system pubkey when shell === "remote". */
  peer?: string;
}

/** A tab lifted out of one window's driver, still fully alive (its shell
 *  session and renderer are untouched — only its screen element is unmounted),
 *  on its way into another window's driver via `adoptTab`. */
export interface DetachedTab {
  tab: TerminalTab;
  heavy: TabHeavy;
}

export interface TerminalDriver {
  newTab(opts?: NewTabOpts): Promise<void>;
  closeTab(id: string): void;
  /** Does this window own the tab? (Which driver a dragged tab came from.) */
  hasTab(id: string): boolean;
  /** Lift a live tab out of this window for `adoptTab` elsewhere. Never kills
   *  the shell. Closes this window when it was the last tab. */
  detachTab(id: string): DetachedTab | null;
  /** Take in a tab detached from another window, landing it before/after
   *  `targetId` (null → append at the end), and focus it. */
  adoptTab(det: DetachedTab, targetId: string | null, after: boolean): void;
  activate(id: string): void;
  cycle(dir: number): void;
  focusActive(): void;
  /** The active tab's provider id — "+" / ⌘T inherit it. */
  activeShell(): string | undefined;
  /** The active tab's cwd (OSC 7), so a new tab opens in the same place. */
  activeCwd(): string | undefined;
  teardown(): void;
}

interface TabHeavy {
  id: string;
  renderer: Renderer;
  session: ShellSession | null;
  screen: El;
  gutter: El;
  cwd?: string;
  /** The tab's model record — carried on the heavy record so window-agnostic
   *  callbacks (the OSC title) write to it directly instead of looking it up
   *  in the store that owned the tab when the callback was registered. */
  tab: TerminalTab;
  /** Set once the tab is really gone (killed). A tab that merely LEFT this
   *  window (detached for another one) is not closed — the distinction is
   *  what keeps an in-flight `newTab` from killing a tab it just donated. */
  closed?: boolean;
}

export function createTerminalDriver(
  hostEl: unknown,
  store: TerminalStore,
  cb: TerminalDriverCallbacks,
): TerminalDriver {
  const heavy = new Map<string, TabHeavy>();
  let disposed = false;

  function killHeavy(rec: TabHeavy): void {
    rec.closed = true;
    rec.session?.kill();
    rec.renderer?.dispose();
  }

  function activate(id: string): void {
    const rec = heavy.get(id);
    if (!rec) return;
    store.activeId.set(id);
    for (const [tid, t] of heavy) {
      t.screen.style("display", tid === id ? "block" : "none");
    }
    rec.renderer.fit();
    rec.renderer.focus();
  }

  function focusActive(): void {
    const id = store.activeId.get();
    if (id) heavy.get(id)?.renderer.focus();
  }

  function cycle(dir: number): void {
    const ids = store.ids();
    if (ids.length < 2) return;
    const i = ids.indexOf(store.activeId.get() ?? "");
    activate(ids[(i + dir + ids.length) % ids.length]);
  }

  /** Drop a tab from this window's model + DOM (the shared half of closing a
   *  tab and detaching one for another window) and settle what's left. */
  function removeTab(rec: TabHeavy, closeWindow: () => void): void {
    const idx = store.ids().indexOf(rec.id);
    const wasActive = store.activeId.get() === rec.id;
    rec.screen.remove();
    heavy.delete(rec.id);
    store.removeTab(rec.id);
    if (store.count() === 0) {
      closeWindow();
      return;
    }
    if (wasActive) {
      const rest = store.ids();
      activate(rest[Math.min(idx, rest.length - 1)]);
    }
  }

  function closeTab(id: string): void {
    const rec = heavy.get(id);
    if (!rec) return;
    killHeavy(rec);
    removeTab(rec, cb.onEmpty);
  }

  function hasTab(id: string): boolean {
    return heavy.has(id);
  }

  function detachTab(id: string): DetachedTab | null {
    const rec = heavy.get(id);
    const tab = store.getTab(id);
    if (!rec || !tab) return null;
    // The session and renderer keep running — only the screen leaves the DOM,
    // to be re-mounted by the receiving window's adoptTab. Closing an emptied
    // source window is deferred a microtask so the adopt (which runs right
    // after this returns) completes before the window teardown sweep.
    removeTab(rec, () => queueMicrotask(() => cb.onEmpty()));
    return { tab, heavy: rec };
  }

  function adoptTab(det: DetachedTab, targetId: string | null, after: boolean): void {
    if (disposed) {
      killHeavy(det.heavy);
      return;
    }
    mountHostChild(hostEl, det.heavy.screen);
    heavy.set(det.tab.id, det.heavy);
    // Numbering is per-window, so an adopted tab can arrive with a number this
    // window already shows — give it a fresh one (and re-label it if it was
    // still wearing the number as its fallback title, i.e. the shell never set
    // one). Otherwise just make sure this window never re-issues its number.
    if (store.tabs.get().some((t) => t.n === det.tab.n)) {
      const wasFallback = det.tab.title.get() === String(det.tab.n);
      det.tab.n = store.nextNumber();
      if (wasFallback) det.tab.title.set(String(det.tab.n));
    } else {
      store.reserveNumber(det.tab.n);
    }
    store.insertTab(det.tab, targetId, after);
    // The tab's keyboard shortcuts (new/close/cycle) act on the window that
    // owns it — rebind them to THIS driver, or ⌘W would try to close it in the
    // window it came from (and ⌘T would open a tab there).
    det.heavy.renderer.onKey(handleKey);
    activate(det.tab.id);
  }

  function activeCwd(): string | undefined {
    const id = store.activeId.get();
    return id ? heavy.get(id)?.cwd : undefined;
  }
  function activeShell(): string | undefined {
    const id = store.activeId.get();
    return id ? store.getTab(id)?.shell : undefined;
  }

  // Tab shortcuts intercepted before the renderer forwards the key to the shell.
  // Returning false swallows the event. Meta (⌘) OR Ctrl+Shift to avoid
  // clobbering terminal control chars.
  function handleKey(k: KeySample): boolean {
    if (k.kind !== "down") return true;
    const mod = k.meta || (k.ctrl && k.shift);
    if (mod && k.code === "KeyT") {
      k.preventDefault();
      void newTab({ shell: activeShell(), cwd: activeCwd() });
      return false;
    }
    if (mod && k.code === "KeyW") {
      k.preventDefault();
      const id = store.activeId.get();
      if (id) closeTab(id);
      return false;
    }
    if (k.ctrl && k.code === "Tab") {
      k.preventDefault();
      cycle(k.shift ? -1 : 1);
      return false;
    }
    if (k.meta && k.shift && k.code === "BracketRight") {
      k.preventDefault();
      cycle(1);
      return false;
    }
    if (k.meta && k.shift && k.code === "BracketLeft") {
      k.preventDefault();
      cycle(-1);
      return false;
    }
    // Jump to previous/next prompt (OSC 133 marks).
    if (mod && (k.code === "ArrowUp" || k.code === "ArrowDown")) {
      const r = heavy.get(store.activeId.get() ?? "")?.renderer;
      const ms = r?.marks?.() ?? [];
      if (ms.length) {
        // ms non-empty implies r exists (ms came from r.marks()).
        k.preventDefault();
        const { top } = r!.viewport();
        const target =
          k.code === "ArrowUp"
            ? [...ms].reverse().find((m) => m.line < top)
            : ms.find((m) => m.line > top);
        if (target) r!.scrollToAbsLine(target.line);
        return false;
      }
    }
    return true;
  }

  async function newTab(opts: NewTabOpts = {}): Promise<void> {
    const defs = store.tabDefaults();
    const rendererKind = opts.renderer ?? defs.renderer;
    const shell = providerById(opts.shell ?? "") ? (opts.shell as string) : defs.shell;
    const provider = providerById(shell);
    const n = store.nextNumber();
    const id = store.mintId(n);

    const screen = createEl("div");
    screen.style("position", "absolute");
    screen.style("inset", "0");
    screen.style("background", "var(--bg-input)");
    mountHostChild(hostEl, screen);

    // Build the renderer (Ghostty's is async — it compiles WASM the first time).
    let renderer: Renderer;
    try {
      renderer = await makeRenderer(rendererKind);
    } catch (err) {
      console.error(`[terminal] ${rendererKind} renderer init failed:`, err);
      screen.remove();
      return;
    }
    if (disposed) {
      renderer.dispose();
      screen.remove();
      return;
    }

    // The OSC-133 prompt-mark gutter overlay (hidden until the first mark).
    const gutter = createEl("div");
    gutter.style("position", "absolute");
    gutter.style("inset", "0 auto 0 0");
    gutter.style("width", "9px");
    gutter.style("pointer-events", "none");
    gutter.style("z-index", "2");
    gutter.style("display", "none");
    screen.append(gutter);

    const tab: TerminalTab = { id, n, shell, rendererKind, title: signal(String(n)) };
    const rec: TabHeavy = { id, renderer, session: null, screen, gutter, cwd: undefined, tab };
    heavy.set(id, rec);
    store.addTab(tab);

    // The tab label tracks the shell's OSC title; number fallback. Written
    // through the tab RECORD, not a store lookup — the record travels with the
    // tab when it's dragged into another window, a store lookup would not.
    renderer.onTitle?.((title: string) => {
      tab.title.set(title?.trim() || String(tab.n));
    });
    // Bell (BEL / OSC visual bell): a short beep + a one-shot pane flash.
    renderer.onBell?.(() => {
      beep({ freq: 660, type: "sine", volume: 0.06, decay: 0.18 });
      flashBell(screen);
    });
    renderer.onCwd?.((path: string) => {
      rec.cwd = path;
    });
    renderer.onClipboard?.((text: string) => {
      const nav = globalThis.navigator as { clipboard?: { writeText(s: string): Promise<void> } };
      nav.clipboard?.writeText(text).catch(() => {});
    });
    renderer.onNotify?.(({ title, body }: { title?: string; body?: string }) => {
      notify(body || title || "", { title: body ? title || "Terminal" : "Terminal" });
    });
    renderer.onLink?.((url: string) => openTerminalLink(url));

    const drawGutter = () => {
      const ms = renderer.marks?.() ?? [];
      gutter.clearChildren();
      if (!ms.length) return;
      const { top, rows, cellHeight } = renderer.viewport();
      if (!cellHeight) return;
      gutter.style("display", "block");
      for (const m of ms) {
        const row = m.line - top;
        if (row < 0 || row >= rows) continue;
        const dot = createEl("button");
        dot.style("position", "absolute");
        dot.style("left", "1px");
        dot.style("width", "7px");
        dot.style("height", "7px");
        dot.style("padding", "0");
        dot.style("border", "none");
        dot.style("border-radius", "1px");
        dot.style("pointer-events", "auto");
        dot.style("cursor", "var(--cursor-pointer)");
        dot.style(
          "background",
          m.exit
            ? "rgb(var(--c-warn) / 0.9)"
            : m.running
              ? "rgb(var(--c-fg) / 0.4)"
              : "rgb(var(--c-accent) / 0.65)",
        );
        dot.style("top", `${Math.round(row * cellHeight + (cellHeight - 7) / 2)}px`);
        tooltip(dot, m.running ? "Running…" : m.exit === undefined ? "Prompt" : `Exit ${m.exit}`);
        dot.on("click", () => renderer.scrollToAbsLine(m.line));
        gutter.append(dot);
      }
    };
    renderer.onMarksChanged?.(drawGutter);
    renderer.onViewportChange?.(drawGutter);
    renderer.onResize(() => requestAnimationFrame(drawGutter));

    // Show the new pane before opening the renderer so it lays out with real
    // dims (open + fit on a display:none element gives a 0×0 grid).
    activate(id);
    renderer.open(screen);
    renderer.fit();
    renderer.onKey(handleKey);

    try {
      const session = await OPENERS[shell]({
        winsize: { cols: renderer.cols(), rows: renderer.rows() },
        cwd: provider?.cwd ? opts.cwd : undefined,
        peer: opts.peer,
      });
      // `rec.closed` — NOT `heavy.has(id)`: the tab may have been dragged into
      // another window while the shell was opening, in which case it is very
      // much alive and this wiring (all window-agnostic) still belongs to it.
      if (rec.closed) {
        session.kill();
        return;
      }
      rec.session = session;
      renderer.onData((bytes: Uint8Array) => session.write(bytes));
      session.onData((bytes: Uint8Array) => renderer.write(bytes));
      renderer.onResize((cols: number, rows: number) => session.resize(cols, rows));
      renderer.fit();
      if (heavy.get(id) === rec && store.activeId.get() === id) renderer.focus();
    } catch (err) {
      const msg = (err as { message?: unknown } | null)?.message ?? err;
      renderer.write(enc.encode(`\r\n\x1b[31mterminal: ${msg}\x1b[0m\r\n`));
    }
  }

  function teardown(): void {
    disposed = true;
    stopObserveSize();
    for (const rec of heavy.values()) killHeavy(rec);
    heavy.clear();
  }

  // Refocus the active tab on any pointer activity in the panes (doom-style),
  // and keep the active grid fitted as the window resizes.
  onHostPointerDown(hostEl, () => focusActive());
  const stopObserveSize = observeHostSize(hostEl, () => {
    const id = store.activeId.get();
    if (id) heavy.get(id)?.renderer.fit();
  });

  return {
    newTab,
    closeTab,
    hasTab,
    detachTab,
    adoptTab,
    activate,
    cycle,
    focusActive,
    activeShell,
    activeCwd,
    teardown,
  };
}

// Visual bell: restart a brief overlay fade on the screen pane. Built inline
// (no app CSS sheet) with a WAAPI keyframe (El.animate) so no @keyframes
// rule is needed.
function flashBell(screen: El): void {
  const flash = createEl("div");
  flash.style("position", "absolute");
  flash.style("inset", "0");
  flash.style("background", "rgb(var(--c-fg) / 0.22)");
  flash.style("pointer-events", "none");
  flash.style("z-index", "3");
  screen.append(flash);
  flash
    .animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: "ease-out" })
    .then(() => flash.remove());
}
