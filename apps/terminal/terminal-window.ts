// Terminal window policy and session wiring. The app composes ordinary
// widgets; xterm/Ghostty and all browser objects stay below sdk/platform.

import { signal, type Signal } from "../../sdk/std/signal.ts";
import { nextFrame } from "../../sdk/gui/environment.ts";
import { loadAppModule } from "../../sdk/system/apps.ts";
import { getClipboardText, readSystemClipboard } from "../../sdk/system/clipboard.ts";
import { Surf } from "../../sdk/system/scripting/clients.ts";
import { dispatchUrl, isInternalUrl } from "../../sdk/system/urls.ts";
import { notify } from "../../sdk/system/notify.ts";
import { beep } from "../../sdk/system/audio.ts";
import type { DocumentLayout } from "../../sdk/gui/document-layout.ts";
import {
  Box,
  Button,
  TerminalSurface,
  accentColor,
  foregroundColor,
  inputColor,
  warningColor,
  type TerminalKey,
  type TerminalMark,
  type TerminalSurfaceReady,
  type TerminalViewport,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { openShSession } from "../../sdk/lib/sh/session.ts";
import { openLoginShell } from "../../sdk/system/login-shell.ts";
import { providerById, tabGlyph } from "./terminal-model.ts";
import { readLocalStorage } from "../../sdk/system/prefs/storage.ts";
import type { TerminalStore, TerminalTab } from "./store.ts";

import { createTerminalFind } from "./find.ts";
import { applyStickyModifiers, encodeExtraKey, type ExtraKeyId } from "./mobile-keys.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";

const enc = new TextEncoder();

// Refit tracing, off unless asked for: localStorage["yore.terminal.fitDebug"]="1".
// A pane is fitted from three places (activation, the well's resize, the pane's
// own box settling), and "my terminal came back the wrong size" is only
// diagnosable if which of them ran — and whether it threw — is observable.
const fitDebug = readLocalStorage("yore.terminal.fitDebug") === "1";
function fitDbg(...parts: unknown[]): void {
  if (fitDebug) console.log("[terminal-fit]", ...parts);
}

export interface ShellSession {
  kill(): void;
  write(bytes: Uint8Array): void;
  onData(fn: (bytes: Uint8Array) => void): void;
  resize(cols: number, rows: number): void;
  /** Hears the shell end by itself; its tab then closes. */
  onExit?(fn: () => void): void;
  /** The folder it is in, for a shell that does not say it itself (OSC 7). */
  cwd?(): string | null;
  /** Whether a command is running in it. */
  busy?(): boolean;
}

interface OpenerOpts {
  winsize: { cols: number; rows: number };
  cwd?: string;
  peer?: string;
  command?: readonly string[];
  env?: Record<string, string>;
}

async function openRemoteTab(opts: OpenerOpts): Promise<ShellSession> {
  const { openRemoteSession } = await import("../../sdk/system/shell-server/p2p-client.ts");
  if (!opts.peer) throw new Error("remote: peer pubkey required");
  return openRemoteSession({ pubkey: opts.peer, winsize: opts.winsize });
}

const OPENERS: Record<string, (opts: OpenerOpts) => Promise<ShellSession>> = {
  system: ({ winsize, cwd, command, env }: OpenerOpts) =>
    // The terminal it is told of must be one its programs know (terminfo).
    promiseFrom(() =>
      openLoginShell({ winsize, cwd, command, env: { ...env, TERM: "xterm-256color" } }),
    ),
  ash: openShSession,
  linux: async () => (await loadAppModule("linux")).openConsole?.(),
  remote: openRemoteTab,
} as unknown as Record<string, (opts: OpenerOpts) => Promise<ShellSession>>;

async function openTerminalLink(url: string): Promise<void> {
  if (!url) return;
  if (isInternalUrl(url)) {
    await dispatchUrl(url);
    return;
  }
  if (/^https?:\/\//i.test(url)) {
    await Surf.openWindow({ url });
  }
}

export interface TerminalDriverCallbacks {
  onEmpty(this: void): void;
  ctrlActive?: Signal<boolean>;
  altActive?: Signal<boolean>;
}

export interface NewTabOpts {
  shell?: string;
  cwd?: string;
  peer?: string;
  /** What a shell of this computer's runs in its place. */
  command?: readonly string[];
  /** A process attached directly to this tab, without launching a shell. */
  session?: () => Promise<ShellSession>;
  title?: string;
}

export interface DetachedTab {
  tab: TerminalTab;
  heavy: TabHeavy;
}

export interface TerminalDriver {
  newTab(opts?: NewTabOpts): Promise<void>;
  closeTab(id: string): void;
  hasTab(id: string): boolean;
  detachTab(id: string): DetachedTab | null;
  adoptTab(det: DetachedTab): void;
  activate(id: string): void;
  cycle(dir: number): void;
  focusActive(): void;
  sendExtraKey(key: ExtraKeyId): void;
  pasteClipboard(): Promise<void>;
  toggleFind(): void;
  activeShell(): string | undefined;
  activeCwd(): string | undefined;
  /** How many tabs have a command running. */
  busyTabs(): number;
  teardown(): void;
}

interface TabHeavy {
  id: string;
  terminal: TerminalSurface;
  session: ShellSession | null;
  opening: boolean;
  screen: Box;
  gutter: Box;
  error: Text;
  find: ReturnType<typeof createTerminalFind>;
  cwd?: string;
  tab: TerminalTab;
  handleKey: (key: TerminalKey) => boolean;
  isActive: () => boolean;
  /** Its shell ended by itself. */
  ended: () => void;
  closed?: boolean;
}

export function createTerminalDriver(
  tabs: DocumentLayout<TerminalTab>,
  store: TerminalStore,
  callbacks: TerminalDriverCallbacks,
): TerminalDriver {
  const heavy = new Map<string, TabHeavy>();
  let disposed = false;

  // The layout hosts each pane: it parents the screen the first time its tab
  // is activated, hides it while another tab is active (the shell keeps
  // running), moves it — alive — when the tab moves to another group or
  // window, and disposes it when the id leaves every Terminal window.
  tabs.onPaneNeeded((id) =>
    tabs.paneContent(id, heavy.get(id)?.screen ?? new Box().absolute().inset(0)),
  );

  function killHeavy(rec: TabHeavy): void {
    if (rec.closed) return;
    rec.closed = true;
    rec.session?.kill();
    rec.screen.dispose();
  }

  // Setting the active id shows that tab's pane (the well's binding runs
  // synchronously), so the fit/focus below measures a visible terminal.
  function activate(id: string): void {
    const rec = heavy.get(id);
    if (!rec) return;
    store.activeId.set(id);
    rec.terminal.fit();
    if (rec.find.isOpen()) rec.find.focus();
    else rec.terminal.focusTerminal();
  }
  tabs.onActivate(activate);

  function focusActive(): void {
    const id = store.activeId.get();
    const rec = id ? heavy.get(id) : undefined;
    if (rec?.find.isOpen()) rec.find.focus();
    else rec?.terminal.focusTerminal();
  }

  function openFind(): void {
    heavy.get(store.activeId.get() ?? "")?.find.open();
  }

  function toggleFind(): void {
    const active = heavy.get(store.activeId.get() ?? "");
    if (!active) return;
    if (active.find.isOpen()) active.find.close();
    else active.find.open();
  }

  function consumeModifiers(): { ctrl: boolean; alt: boolean } {
    const ctrl = callbacks.ctrlActive?.get() ?? false;
    const alt = callbacks.altActive?.get() ?? false;
    if (ctrl) callbacks.ctrlActive?.set(false);
    if (alt) callbacks.altActive?.set(false);
    return { ctrl, alt };
  }

  function sendExtraKey(key: ExtraKeyId): void {
    const active = heavy.get(store.activeId.get() ?? "");
    if (!active?.session) return;
    const bytes = encodeExtraKey(key, consumeModifiers());
    if (bytes.length) active.session.write(bytes);
  }

  async function pasteClipboard(): Promise<void> {
    const active = heavy.get(store.activeId.get() ?? "");
    if (!active?.session) return;
    const text = (await readSystemClipboard()) ?? getClipboardText();
    if (!text) return;
    active.session.write(enc.encode(text));
  }

  function cycle(dir: number): void {
    // Ctrl+Tab walks the focused group's strip, in its order.
    const ids = [...tabs.focusedTabs()];
    if (ids.length < 2) return;
    const index = ids.indexOf(store.activeId.get() ?? "");
    const id = ids[(index + dir + ids.length) % ids.length];
    if (id !== undefined) activate(id);
  }

  function removeTab(rec: TabHeavy, closeWindow: () => void): void {
    const wasActive = store.activeId.get() === rec.id;
    heavy.delete(rec.id);
    // The layout picks the next tab — a neighbour in the same group — and
    // writes it to `activeId`; fit and focus whatever it chose.
    store.removeTab(rec.id);
    if (store.count() === 0) {
      closeWindow();
      return;
    }
    const next = store.activeId.get();
    if (wasActive && next) activate(next);
  }

  function closeTab(id: string): void {
    const rec = heavy.get(id);
    if (!rec) return;
    killHeavy(rec);
    removeTab(rec, callbacks.onEmpty);
  }

  function hasTab(id: string): boolean {
    return heavy.has(id);
  }

  function detachTab(id: string): DetachedTab | null {
    const rec = heavy.get(id);
    const tab = store.getTab(id);
    if (!rec || !tab) return null;
    // The tab is moving to another window, not closing: its record leaves this
    // store, and the layout holds the live pane for the window it lands in.
    removeTab(rec, () => {
      queueMicrotask(() => {
        callbacks.onEmpty();
      });
    });
    return { tab, heavy: rec };
  }

  function bindOwner(rec: TabHeavy): void {
    rec.handleKey = handleKey;
    rec.isActive = () => heavy.get(rec.id) === rec && store.activeId.get() === rec.id;
    rec.ended = () => {
      if (heavy.get(rec.id) === rec) closeTab(rec.id);
    };
  }

  function adoptTab(detached: DetachedTab): void {
    if (disposed) {
      killHeavy(detached.heavy);
      return;
    }
    heavy.set(detached.tab.id, detached.heavy);
    bindOwner(detached.heavy);
    if (store.tabs.get().some((tab) => tab.n === detached.tab.n)) {
      const wasFallback = detached.tab.title.get() === String(detached.tab.n);
      detached.tab.n = store.nextNumber();
      if (wasFallback) detached.tab.title.set(String(detached.tab.n));
    } else {
      store.reserveNumber(detached.tab.n);
    }
    store.adoptTab(detached.tab);
    activate(detached.tab.id);
  }

  function activeCwd(): string | undefined {
    const rec = heavy.get(store.activeId.get() ?? "");
    return rec?.session?.cwd?.() ?? rec?.cwd;
  }

  function activeShell(): string | undefined {
    const id = store.activeId.get();
    return id ? store.getTab(id)?.shell : undefined;
  }

  function handleKey(key: TerminalKey): boolean {
    if (key.kind !== "down") return true;
    const mod = key.meta || (key.ctrl && key.shift);
    if (mod && key.code === "KeyF") {
      openFind();
      return false;
    }
    const active = heavy.get(store.activeId.get() ?? "");
    if (key.code === "F3") {
      if (!active?.find.isOpen()) openFind();
      else active.find.step(key.shift ? -1 : 1);
      return false;
    }
    if (key.code === "Escape" && active?.find.isOpen()) {
      active.find.close();
      return false;
    }
    if (mod && key.code === "KeyT") {
      void newTab({ shell: activeShell(), cwd: activeCwd() });
      return false;
    }
    if (mod && key.code === "KeyW") {
      const id = store.activeId.get();
      if (id) closeTab(id);
      return false;
    }
    if (key.ctrl && key.code === "Tab") {
      cycle(key.shift ? -1 : 1);
      return false;
    }
    if (key.meta && key.shift && key.code === "BracketRight") {
      cycle(1);
      return false;
    }
    if (key.meta && key.shift && key.code === "BracketLeft") {
      cycle(-1);
      return false;
    }
    if (mod && (key.code === "ArrowUp" || key.code === "ArrowDown")) {
      const terminal = heavy.get(store.activeId.get() ?? "")?.terminal;
      const marks = terminal?.marks() ?? [];
      if (terminal && marks.length) {
        const { top } = terminal.viewport();
        let target: TerminalMark | undefined;
        if (key.code === "ArrowUp") {
          for (let index = marks.length - 1; index >= 0; index -= 1) {
            const mark = marks[index];
            if (mark && mark.line < top) {
              target = mark;
              break;
            }
          }
        } else {
          target = marks.find((mark) => mark.line > top);
        }
        if (target) terminal.scrollToLine(target.line);
        return false;
      }
    }
    return true;
  }

  function clearGutter(gutter: Box): void {
    while (gutter.childNodes.length) {
      const child = gutter.childNodes[0];
      if (!child) throw new Error("Terminal gutter child list is inconsistent");
      child.dispose();
    }
  }

  function drawGutter(rec: TabHeavy): void {
    if (rec.terminal.lifecycle !== "mounted") return;
    let marks: readonly TerminalMark[];
    let viewport: TerminalViewport;
    try {
      marks = rec.terminal.marks();
      viewport = rec.terminal.viewport();
    } catch {
      return;
    }
    clearGutter(rec.gutter);
    if (!marks.length || !viewport.cellHeight) {
      rec.gutter.display("none");
      return;
    }
    rec.gutter.display("block");
    for (const mark of marks) {
      const row = mark.line - viewport.top;
      if (row < 0 || row >= viewport.rows) continue;
      rec.gutter.child(
        new Button()
          .absolute()
          .left(1)
          .top(Math.round(row * viewport.cellHeight + (viewport.cellHeight - 7) / 2))
          .w(7)
          .h(7)
          .minW(0)
          .p(0)
          .noBorder()
          .rounded(1)
          .pointerEvents("auto")
          .cursor("pointer")
          .background(
            mark.exit ? warningColor(0.9) : mark.running ? foregroundColor(0.4) : accentColor(0.65),
          )
          .tooltip(
            mark.running
              ? "Running…"
              : mark.exit === undefined
                ? "Prompt"
                : `Exit ${String(mark.exit)}`,
          )
          .onClick(() => {
            rec.terminal.scrollToLine(mark.line);
          }),
      );
    }
  }

  async function openShell(
    rec: TabHeavy,
    size: TerminalSurfaceReady,
    options: NewTabOpts,
  ): Promise<void> {
    // Closing the tab can mutate this flag while its session is opening.
    const isClosed = (): boolean => rec.closed === true;
    if (isClosed()) return;
    if (rec.session) {
      rec.session.resize(size.cols, size.rows);
      if (rec.isActive() && !rec.find.isOpen()) rec.terminal.focusTerminal();
      return;
    }
    if (rec.opening) return;
    rec.opening = true;
    const provider = providerById(rec.tab.shell);
    try {
      const opener = options.session ?? OPENERS[rec.tab.shell];
      if (!opener) throw new Error(`No terminal session opener for ${rec.tab.shell}`);
      const session = await opener({
        winsize: size,
        env: {
          TERM: size.imageProtocol === "kitty" ? "xterm-kitty" : "xterm-256color",
          TERM_PROGRAM: "Yore",
          COLORTERM: "truecolor",
        },
        cwd: provider?.cwd ? options.cwd : undefined,
        peer: options.peer,
        command: options.command,
      });
      if (isClosed()) {
        session.kill();
        return;
      }
      rec.session = session;
      session.onData((bytes) => rec.terminal.write(bytes));
      // The window that has the tab by then closes it.
      session.onExit?.(() => {
        rec.ended();
      });
      rec.terminal.fit();
      if (rec.isActive() && !rec.find.isOpen()) rec.terminal.focusTerminal();
    } catch (error) {
      const message = (error as { message?: unknown } | null)?.message ?? error;
      // Preserve native template coercion, including throwing for Symbol values.
      // oxlint-disable-next-line typescript/restrict-template-expressions
      rec.terminal.write(enc.encode(`\r\n\x1b[31mterminal: ${message}\x1b[0m\r\n`));
    } finally {
      rec.opening = false;
    }
  }

  function newTab(options: NewTabOpts = {}): Promise<void> {
    return promiseFrom(() => {
      const defaults = store.tabDefaults();
      const shell = options.session
        ? "command"
        : providerById(options.shell ?? "")
          ? (options.shell as string)
          : defaults.shell;
      const n = store.nextNumber();
      const id = store.mintId(n);

      const gutter = new Box()
        .absolute()
        .top(0)
        .bottom(0)
        .left(0)
        .w(9)
        .noPointer()
        .z(2)
        .display("none");
      const error = new Text("")
        .absolute()
        .inset(0)
        .flexCol()
        .items("center")
        .justify("center")
        .foreground(warningColor())
        .display("none")
        .z(4);
      const terminal = new TerminalSurface().absolute().inset(0).background(inputColor());
      const screen = new Box()
        .absolute()
        .inset(0)
        .background(inputColor())
        .child(terminal)
        .child(gutter)
        .child(error);
      const find = createTerminalFind(terminal, gutter);
      screen.child(find.panel);
      const tab: TerminalTab = {
        id,
        n,
        shell,
        title: signal(options.title ?? String(n)),
        icon: tabGlyph(shell),
        tooltip: options.title ?? providerById(shell)?.label ?? shell,
      };
      const rec: TabHeavy = {
        id,
        terminal,
        session: null,
        opening: false,
        screen,
        gutter,
        error,
        find,
        tab,
        handleKey: () => true,
        isActive: () => false,
        ended: () => {},
      };
      bindOwner(rec);

      // A pane's own box settling is the only honest cue that a fit will measure
      // something real. `activate()` fits synchronously, which is right for a
      // pane that is already laid out but a tick too early for one that was just
      // (re)parented — the cross-window adopt path, where the pane moves into
      // another window's well and would otherwise keep the 1-cell backing store
      // it measured while detached.
      //
      // The guards are rec-owned on purpose. An adopted pane outlives the driver
      // that built it, so a `disposed` check here would silently kill the refit
      // of a tab whose origin window closed behind it; `bindOwner` re-points
      // `isActive` at whichever driver owns the tab now.
      screen.onResize((size) => {
        if (rec.closed || !rec.isActive()) return;
        // A pane in flight between windows reports a 0-size resize on its way
        // out, and its renderer attachment is gone until it lands again.
        if (!size.width || !size.height || screen.lifecycle !== "mounted") {
          fitDbg("skip", rec.id, `${String(size.width)}x${String(size.height)}`, screen.lifecycle);
          return;
        }
        try {
          const fitted = rec.terminal.fit();
          fitDbg(
            "fit",
            rec.id,
            `${String(size.width)}x${String(size.height)}`,
            `${String(fitted.cols)}x${String(fitted.rows)}`,
          );
        } catch (error) {
          // Mid-move: the pane sits between renderer attachments. The resize that
          // follows its landing is the one that fits it.
          fitDbg("threw", rec.id, (error as { message?: unknown } | null)?.message ?? error);
        }
      });

      terminal
        .onData((bytes) => {
          const mods =
            callbacks.ctrlActive?.get() || callbacks.altActive?.get() ? consumeModifiers() : null;
          const out = mods ? applyStickyModifiers(bytes, mods) : bytes;
          rec.session?.write(out);
        })
        .onTitle((title) => {
          tab.title.set(title.trim() || String(tab.n));
        })
        .onBell(() => {
          beep({ freq: 660, type: "sine", volume: 0.06, decay: 0.18 });
          flashBell(screen);
        })
        .onCwd((path) => {
          rec.cwd = path;
        })
        .onClipboardRequest((text) => terminal.writeClipboard(text))
        .onNotification(({ title, body }) => {
          notify(body || title || "", { title: body ? title || "Terminal" : "Terminal" });
        })
        .onLink((url) => void openTerminalLink(url))
        .onMarksChange(() => {
          drawGutter(rec);
        })
        .onViewportChange(() => {
          drawGutter(rec);
        })
        .onTerminalResize((size) => {
          rec.session?.resize(size.cols, size.rows);
          nextFrame(rec.terminal, () => {
            drawGutter(rec);
          });
        })
        .onKey((key) => {
          if (!rec.handleKey(key)) key.consume();
        })
        .onReady((size) => void openShell(rec, size, options))
        .onError((message) => {
          console.error(`[terminal] initialization failed: ${message}`);
          error.text(`Terminal renderer failed: ${message}`).display("flex");
        });

      heavy.set(id, rec);
      store.addTab(tab);
      activate(id);
    });
  }

  function teardown(): void {
    if (disposed) return;
    disposed = true;
    for (const rec of heavy.values()) killHeavy(rec);
    heavy.clear();
  }

  tabs.onPointerPress(() => {
    if (!disposed) focusActive();
  });
  // No well-level resize->fit here on purpose. Every pane refits from its OWN
  // box settling (see the `screen.onResize` above), which fires for the same
  // window resizes, measures the box the terminal actually fills, and — unlike
  // a fit driven off the well — can tell a pane that is merely between renderer
  // attachments from one that is ready to be measured.

  return {
    newTab,
    closeTab,
    hasTab,
    detachTab,
    adoptTab,
    activate,
    cycle,
    focusActive,
    sendExtraKey,
    pasteClipboard,
    toggleFind,
    activeShell,
    activeCwd,
    busyTabs: () => [...heavy.values()].filter((rec) => rec.session?.busy?.()).length,
    teardown,
  };
}

function flashBell(screen: Box): void {
  const flash = new Box()
    .absolute()
    .inset(0)
    .background(foregroundColor(0.22))
    .noPointer()
    .z(3)
    .opacity(0);
  screen.child(flash);
  flash.enter({ opacity: 1 }, 120);
  setTimeout(() => {
    flash.dispose();
  }, 150);
}
