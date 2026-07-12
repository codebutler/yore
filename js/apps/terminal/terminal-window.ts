// terminal-window.ts — the DOM-owning driver for a Terminal window. The toolkit
// view (view.ts) builds the tab strip + "+" button as widgets and hands this
// file the ONE empty panes-host element (via Widget.hostEl); everything that
// genuinely needs DOM/WebGL — the per-tab renderer screens, the xterm.js/Ghostty
// renderer instances, the WASI shell sessions, keyboard focus, tab keyboard
// shortcuts, the OSC-133 prompt-mark gutter, and the visual bell — lives here.
// Same seam as cam/machines: a typed .ts driver reached from index.ts.
// DOM-typed: checked with the real `dom` lib by tsconfig.drivers.json (whose
// `files` list also exempts it from the no-DOM gate), zero `any` — the
// `.hostEl()` element is cast once at entry. The renderers + shell sessions
// + term-* modules stay untouched .js behind this boundary (typed structurally
// at the seam below).

import { signal } from "../../../sdk/gui/reactive.ts";
import { importCss } from "../../css-import.js";
import { loadAppModule } from "../../app-registry.js";
import { dispatchUrl, isInternalUrl } from "../../url-schemes.js";
import { notify } from "../../notify.js";
import { beep } from "../../audio.js";
import { tooltip } from "../../tooltip.js";
import { createXtermRenderer } from "./renderer-xterm.js";
import { openSession } from "./session.js";
import { openShSession } from "./sh-session.js";
import { providerById } from "./terminal-model.ts";
import type { TerminalStore } from "./store.ts";

const enc = new TextEncoder();

// Structural seam types for the .js renderer duplex + shell session
// (renderer-xterm.js / renderer-ghostty.js / session.js are checkJs:false).
interface PromptMark {
  line: number;
  exit?: number;
  running?: boolean;
}
interface Renderer {
  open(el: HTMLElement): void;
  dispose(): void;
  fit(): void;
  focus(): void;
  write(bytes: Uint8Array): void;
  cols(): number;
  rows(): number;
  viewport(): { top: number; rows: number; cellHeight: number };
  scrollToAbsLine(line: number): void;
  marks?(): PromptMark[];
  onKey(fn: (e: KeyboardEvent) => boolean): void;
  onData(fn: (bytes: Uint8Array) => void): void;
  onResize(fn: (cols: number, rows: number) => void): void;
  onTitle?(fn: (title: string) => void): void;
  onBell?(fn: () => void): void;
  onCwd?(fn: (path: string) => void): void;
  onClipboard?(fn: (text: string) => void): void;
  onNotify?(fn: (n: { title?: string; body?: string }) => void): void;
  onLink?(fn: (url: string) => void): void;
  onMarksChanged?(fn: () => void): void;
  onViewportChange?(fn: () => void): void;
}
interface ShellSession {
  kill(): void;
  write(bytes: Uint8Array): void;
  onData(fn: (bytes: Uint8Array) => void): void;
  resize(cols: number, rows: number): void;
}
interface OpenerOpts {
  winsize: { cols: number; rows: number };
  cwd?: string;
}

// xterm.css styles the .xterm DOM that renderer.open() creates inside the
// window's shadow root — crucially it hides the off-screen `.xterm-char-measure-
// element` (a row of measurement glyphs that renders as visible garbage without
// it). A toolkit window adopts only the base sheets, so the driver adopts
// xterm.css into the host's shadow root itself, once per root (WeakSet-guarded).
const xtermSheet = importCss(
  import.meta.url,
  "../../../vendor/xterm/xterm.css",
) as Promise<CSSStyleSheet>;
const xtermCssRoots = new WeakSet<Node>();
function ensureXtermCss(el: HTMLElement): void {
  const rootNode = el.getRootNode() as ShadowRoot | Document | null;
  if (!rootNode || xtermCssRoots.has(rootNode)) return;
  xtermCssRoots.add(rootNode);
  xtermSheet
    .then((sheet) => {
      if (!rootNode.adoptedStyleSheets.includes(sheet)) {
        rootNode.adoptedStyleSheets = [...rootNode.adoptedStyleSheets, sheet];
      }
    })
    .catch(() => {});
}

// Session providers — each opens a tab's "shell". The Linux provider reaches the
// Linux app's published openConsole() intent via loadAppModule (network-service
// auto-connect pattern — NOT a cross-app import).
const OPENERS: Record<string, (opts: OpenerOpts) => Promise<ShellSession>> = {
  ash: openShSession,
  js: openSession,
  linux: async () => (await loadAppModule("linux")).openConsole(),
} as unknown as Record<string, (opts: OpenerOpts) => Promise<ShellSession>>;

// Ghostty (default) compiles its ~0.6 MB WASM lazily on first use; xterm.js is
// bundled + synchronous. Both expose the identical renderer duplex.
async function makeRenderer(kind: string): Promise<Renderer> {
  if (kind === "ghostty") {
    const { createGhosttyRenderer } = await import("./renderer-ghostty.js");
    return createGhosttyRenderer() as unknown as Renderer;
  }
  return createXtermRenderer() as unknown as Renderer;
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
}

export interface TerminalDriver {
  newTab(opts?: NewTabOpts): Promise<void>;
  closeTab(id: string): void;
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
  screen: HTMLElement;
  gutter: HTMLElement;
  cwd?: string;
}

export function createTerminalDriver(
  hostEl: unknown,
  store: TerminalStore,
  cb: TerminalDriverCallbacks,
): TerminalDriver {
  const host = hostEl as HTMLElement;
  const doc = document;
  const heavy = new Map<string, TabHeavy>();
  let disposed = false;

  // Adopt xterm.css into this window's shadow root (the host lives in it).
  ensureXtermCss(host);

  function killHeavy(rec: TabHeavy): void {
    rec.session?.kill();
    rec.renderer?.dispose();
  }

  function activate(id: string): void {
    const rec = heavy.get(id);
    if (!rec) return;
    store.activeId.set(id);
    for (const [tid, t] of heavy) {
      t.screen.style.display = tid === id ? "block" : "none";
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

  function closeTab(id: string): void {
    const rec = heavy.get(id);
    if (!rec) return;
    const ids = store.ids();
    const idx = ids.indexOf(id);
    const wasActive = store.activeId.get() === id;
    killHeavy(rec);
    rec.screen.remove();
    heavy.delete(id);
    store.removeTab(id);
    if (store.count() === 0) {
      cb.onEmpty();
      return;
    }
    if (wasActive) {
      const rest = store.ids();
      activate(rest[Math.min(idx, rest.length - 1)]);
    }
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
  function handleKey(e: KeyboardEvent): boolean {
    if (e.type !== "keydown") return true;
    const mod = e.metaKey || (e.ctrlKey && e.shiftKey);
    if (mod && e.code === "KeyT") {
      e.preventDefault();
      void newTab({ shell: activeShell(), cwd: activeCwd() });
      return false;
    }
    if (mod && e.code === "KeyW") {
      e.preventDefault();
      const id = store.activeId.get();
      if (id) closeTab(id);
      return false;
    }
    if (e.ctrlKey && e.code === "Tab") {
      e.preventDefault();
      cycle(e.shiftKey ? -1 : 1);
      return false;
    }
    if (e.metaKey && e.shiftKey && e.code === "BracketRight") {
      e.preventDefault();
      cycle(1);
      return false;
    }
    if (e.metaKey && e.shiftKey && e.code === "BracketLeft") {
      e.preventDefault();
      cycle(-1);
      return false;
    }
    // Jump to previous/next prompt (OSC 133 marks).
    if (mod && (e.code === "ArrowUp" || e.code === "ArrowDown")) {
      const r = heavy.get(store.activeId.get() ?? "")?.renderer;
      const ms = r?.marks?.() ?? [];
      if (ms.length) {
        // ms non-empty implies r exists (ms came from r.marks()).
        e.preventDefault();
        const { top } = r!.viewport();
        const target =
          e.code === "ArrowUp"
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
    const id = `t${n}`;

    const screen = doc.createElement("div");
    screen.style.cssText = "position:absolute;inset:0;background:var(--bg-input);";
    host.appendChild(screen);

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
    const gutter = doc.createElement("div");
    gutter.style.cssText =
      "position:absolute;inset:0 auto 0 0;width:9px;pointer-events:none;z-index:2;display:none;";
    screen.appendChild(gutter);

    const rec: TabHeavy = { id, renderer, session: null, screen, gutter, cwd: undefined };
    heavy.set(id, rec);
    store.addTab({ id, n, shell, rendererKind, title: signal(String(n)) });

    // The tab label tracks the shell's OSC title; number fallback.
    renderer.onTitle?.((title: string) => {
      store.getTab(id)?.title.set(title?.trim() || String(n));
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
      navigator.clipboard?.writeText(text).catch(() => {});
    });
    renderer.onNotify?.(({ title, body }: { title?: string; body?: string }) => {
      notify(body || title || "", { title: body ? title || "Terminal" : "Terminal" });
    });
    renderer.onLink?.((url: string) => openTerminalLink(url));

    const drawGutter = () => {
      const ms = renderer.marks?.() ?? [];
      gutter.replaceChildren();
      if (!ms.length) return;
      const { top, rows, cellHeight } = renderer.viewport();
      if (!cellHeight) return;
      gutter.style.display = "block";
      for (const m of ms) {
        const row = m.line - top;
        if (row < 0 || row >= rows) continue;
        const dot = doc.createElement("button");
        dot.style.cssText =
          "position:absolute;left:1px;width:7px;height:7px;padding:0;border:none;border-radius:1px;" +
          "pointer-events:auto;cursor:var(--cursor-pointer);background:" +
          (m.exit
            ? "rgb(var(--c-warn) / 0.9)"
            : m.running
              ? "rgb(var(--c-fg) / 0.4)"
              : "rgb(var(--c-accent) / 0.65)") +
          ";";
        dot.style.top = `${Math.round(row * cellHeight + (cellHeight - 7) / 2)}px`;
        tooltip(dot, m.running ? "Running…" : m.exit === undefined ? "Prompt" : `Exit ${m.exit}`);
        dot.addEventListener("click", () => renderer.scrollToAbsLine(m.line));
        gutter.appendChild(dot);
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
      });
      if (disposed || !heavy.has(id)) {
        session.kill();
        renderer.dispose();
        return;
      }
      rec.session = session;
      renderer.onData((bytes: Uint8Array) => session.write(bytes));
      session.onData((bytes: Uint8Array) => renderer.write(bytes));
      renderer.onResize((cols: number, rows: number) => session.resize(cols, rows));
      renderer.fit();
      if (store.activeId.get() === id) renderer.focus();
    } catch (err) {
      const msg = (err as { message?: unknown } | null)?.message ?? err;
      renderer.write(enc.encode(`\r\n\x1b[31mterminal: ${msg}\x1b[0m\r\n`));
    }
  }

  function teardown(): void {
    disposed = true;
    ro.disconnect();
    for (const rec of heavy.values()) killHeavy(rec);
    heavy.clear();
  }

  // Refocus the active tab on any pointer activity in the panes (doom-style),
  // and keep the active grid fitted as the window resizes.
  host.addEventListener("pointerdown", () => focusActive());
  const ro = new ResizeObserver(() => {
    const id = store.activeId.get();
    if (id) heavy.get(id)?.renderer.fit();
  });
  ro.observe(host);

  return {
    newTab,
    closeTab,
    activate,
    cycle,
    focusActive,
    activeShell,
    activeCwd,
    teardown,
  };
}

// Visual bell: restart a brief overlay fade on the screen pane. Built inline
// (no app CSS sheet) with a Web Animations keyframe so no @keyframes rule is
// needed.
function flashBell(screen: HTMLElement): void {
  const flash = document.createElement("div");
  flash.style.cssText =
    "position:absolute;inset:0;background:rgb(var(--c-fg) / 0.22);pointer-events:none;z-index:3;";
  screen.appendChild(flash);
  const anim = flash.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: 120,
    easing: "ease-out",
  });
  anim.finished.then(() => flash.remove()).catch(() => flash.remove());
}
