// session.ts — one running Snow Leopard program: the page side of the
// launcher's two workers and the Yore windows its guest windows become.
//
//   engine worker (engine-worker.ts) — runs the vendored launcher until the
//     guest exits. Its window updates go over a MessageChannel straight to
//   painter worker (painter-worker.ts) — draws each guest window into the
//     canvas of the Yore window that shows it, and tells this side where the
//     window is, so the main thread never touches guest pixels.
//
// Rootless: every guest window is its own chromeless Yore window, with its
// Aqua frame drawn by the guest; the guest moves and resizes it, and the Yore
// window follows. The guest display is the desktop's work area, guest (0, 0)
// at its top-left. Window roles come from the guest's window level only,
// never from a title: the menu bar (level 24) is the group's lead (its
// taskbar button), shown while the program is the one the user works in;
// pop-up menus (level 101 and up) float on a desktop surface above every
// window; everything else is an ordinary window of the group.
//
// Input: pointer, wheel and keys on any of the program's canvases go into the
// launcher's input ring (shared memory: the engine worker is blocked in the
// kernel loop and can't receive messages) as guest display points.
//
// Debug: localStorage["yore.champagne.debug"]="1" logs window updates and
// lifecycle as [champagne] lines.

import { Canvas, Surface, type Window } from "../../sdk/gui/toolkit.ts";
import { mountToolkitWindow, onWindowClose } from "../../sdk/system/windows/toolkit-app.ts";
import {
  closeWindow,
  minimizeWindow,
  showWindowGroup,
  windowWorkArea,
} from "../../sdk/system/windows.ts";
import { commitCanvasWorkerFrame, transferCanvasToWorker } from "../../sdk/gui/canvas-surface.ts";
import { postCanvasToWorker } from "../../sdk/lib/engine-worker.ts";
import { toMacKeyCode } from "../../sdk/lib/emulator/keymap.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
import { shortcutPlatform } from "../../sdk/gui/shortcuts.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { acquireResourceLock } from "../../sdk/system/locks.ts";
import {
  markChampagneRootLaunched,
  pruneChampagneRootCaches,
  type ChampagneRoot,
} from "../../sdk/lib/champagne.ts";
import {
  COMMAND,
  CONTROL,
  LEFT_DOWN,
  LEFT_DRAGGED,
  LEFT_UP,
  MOVED,
  OPTION,
  RIGHT_DOWN,
  RIGHT_UP,
  SHIFT,
  createInputRing,
  type InputRing,
} from "../../vendor/champagne/input-ring.mjs";
import type {
  EngineBoot,
  EngineMessage,
  OverlayChange,
  PainterInbound,
  PainterOutbound,
  WindowInfo,
} from "./protocol.ts";
import { buildGuestView } from "./view.ts";
import type { GuestApp } from "./apps.ts";
import { pushChanges, serveVolumes, type Volume } from "../../vendor/champagne/volume-host.mjs";

/** How long a program may take to end once asked before its worker is stopped. */
const QUIT_GRACE_MS = 5000;
/** Window levels (CGWindowLevel) with a role of their own. */
const MENU_BAR_LEVEL = 24;
const POPUP_LEVEL = 100;

const debug = (): boolean => storage.get("yore.champagne.debug") === "1";
const logCategories = (): string | null => storage.get("yore.champagne.log");
function log(...args: unknown[]): void {
  if (debug()) console.log("[champagne]", ...args);
}
// localStorage["yore.champagne.windowDebug"]="1": each guest window's
// placement and minimize/restore, with the Yore window's state.
const windowDebug = (): boolean => storage.get("yore.champagne.windowDebug") === "1";
function wlog(...args: unknown[]): void {
  if (windowDebug()) console.log("[champagne-window]", ...args);
}
function windowState(w: Window): string {
  return `minimized=${String(w.isMinimized())} suspended=${String(w.isSuspended())} visible=${String(w.isVisible())}`;
}

/** What a launch reports while it gets ready. */
export interface LaunchStatus {
  readonly text: string;
  /** Fetching the system: pieces done and to do. */
  readonly done?: number;
  readonly total?: number;
}

export interface SessionOptions {
  readonly app: GuestApp;
  readonly root: ChampagneRoot;
  /** The overlay as last saved. */
  readonly overlay: readonly OverlayChange[];
  /** Pieces to fetch before a first launch (the package's hints). */
  readonly prefetch: readonly number[] | null;
  /** Yore's files, shown to the guest as /Volumes/Yore. */
  readonly volume: Volume;
  /** A document to open, by its YoreFS path (also its path on that volume), or null. */
  readonly document: string | null;
  /** The overlay's changes, as the launcher reports them. */
  onOverlay(changes: readonly OverlayChange[]): void;
  onStatus(status: LaunchStatus): void;
  /** The program's first window drew (milliseconds since the launch began). */
  onReady(ms: number): void;
  onExit(status: number, message: string | null): void;
}

export interface Session {
  readonly app: GuestApp;
  /** Tells the guest that these paths of /Volumes/Yore changed outside it. */
  notify(paths: readonly string[]): void;
  /** Brings the program's windows to the front. */
  front(): void;
  /** Asks the program to end; resolves once its workers are gone. */
  quit(): Promise<void>;
}

interface Mirror {
  readonly id: number;
  readonly popup: boolean;
  info: WindowInfo;
  window: Window | null;
  canvas: Canvas | null;
  dead: boolean;
  unwire: (() => void) | null;
  /** Placed while nobody could see it (minimized, mid-restore): size it once shown. */
  stale: boolean;
  /** Restored in Yore; the guest has been asked for it and has not answered yet. */
  restoring: boolean;
}

export async function startSession(opts: SessionOptions): Promise<Session> {
  const held = await acquireResourceLock("yore.champagne.root");
  if (!held) throw new Error("Champagne is already running in another tab.");
  const lock = held;
  // What to undo if setting up fails before the session is running.
  const undo: (() => void)[] = [() => void lock.release()];
  try {
    const started = performance.now();
    const group = `champagne-${crypto.randomUUID().slice(0, 8)}`;
    const area = windowWorkArea();
    const width = Math.max(640, Math.floor(area.width));
    const height = Math.max(480, Math.floor(area.height));
    const ring: InputRing = createInputRing();
    const channel = new MessageChannel();
    const painter = new Worker(new URL("./painter-worker.ts", import.meta.url), { type: "module" });
    undo.push(() => {
      painter.terminate();
    });
    const engine = new Worker(new URL("./engine-worker.ts", import.meta.url), { type: "module" });
    undo.push(() => {
      engine.terminate();
    });
    const mirrors = new Map<number, Mirror>();
    const stderr: string[] = [];
    let exited = false;
    let ready = false;
    let menuBar: Mirror | null = null;
    // Guest windows closed from Yore: their later updates are ignored, so a
    // window the guest still has does not mount again.
    const dismissed = new Set<number>();
    // The window whose canvas takes the keys: the guest sends them on to its
    // key window, so any of the program's canvases will do while it has focus.
    let focused: Mirror | null = null;
    let resolveExit: () => void = () => {};
    const exitedPromise = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });

    const toPainter = (message: PainterInbound): void => {
      painter.postMessage(message);
    };
    // The port moves to the painter: a transfer list, which toPainter has not.
    const portMessage: PainterInbound = { type: "port", port: channel.port2 };
    painter.postMessage(portMessage, [channel.port2]);
    // Yore's files: each guest call on /Volumes/Yore is a message here, answered
    // from YoreFS while the engine worker waits (yore-volume.ts).
    // The channel is made by hand (not createVolumeChannel) so the page keeps
    // its own port, to close when the session ends. Sizes as the fork's
    // docs/volumes.md gives them: 16 bytes of header, then the largest reply
    // (1 MiB) or the change ring (64 KiB).
    const volumePort = new MessageChannel();
    const volumeReplies = new SharedArrayBuffer(16 + (1 << 20));
    const volumeChanges = new SharedArrayBuffer(16 + (1 << 16));
    const volumes = {
      config: {
        names: ["Yore"],
        port: volumePort.port2,
        buffer: volumeReplies,
        changes: volumeChanges,
      },
      counts: serveVolumes(volumePort.port1, volumeReplies, { Yore: opts.volume }).counts,
    };
    undo.push(() => {
      volumePort.port1.close();
    });

    // ── pop-up menus: canvases on one desktop surface above every window ──
    const popups = new Surface({ shadow: false, layer: "menu" })
      .fixed()
      .inset(0)
      .pointerEvents("none");
    popups.open(desktopEnvironment());
    undo.push(() => {
      popups.dispose();
    });

    // ── input ──
    const isMac = shortcutPlatform() === "mac";
    const flagsOf = (m: { shift: boolean; ctrl: boolean; alt: boolean; meta: boolean }): number =>
      0x100 |
      (m.shift ? SHIFT : 0) |
      (m.alt ? OPTION : 0) |
      (m.meta || (!isMac && m.ctrl) ? COMMAND : 0) |
      (isMac && m.ctrl ? CONTROL : 0);
    const guestX = (clientX: number): number => clientX - area.left;
    const guestY = (clientY: number): number => clientY - area.top;
    // The characters a key that types none sends (NSEvent's function-key range).
    const SPECIAL: Record<string, number> = {
      Enter: 13,
      NumpadEnter: 3,
      Tab: 9,
      Backspace: 127,
      Escape: 27,
      ArrowLeft: 0xf702,
      ArrowRight: 0xf703,
      ArrowDown: 0xf701,
      ArrowUp: 0xf700,
      Delete: 0xf728,
      Home: 0xf729,
      End: 0xf72b,
      PageUp: 0xf72c,
      PageDown: 0xf72d,
    };
    let dragging = false;
    const pointerActions = desktopEnvironment().services.pointerAction;
    if (!pointerActions) throw new Error("Desktop pointer actions are unavailable");
    // A drag that leaves its canvas (a window being moved, a menu being
    // tracked) keeps reporting through the desktop's pointer stream.
    const offPointer = pointerActions.subscribe((e) => {
      if (!dragging) return undefined;
      if (e.phase === "move") {
        ring.mouse(LEFT_DRAGGED, guestX(e.x), guestY(e.y), 0, flagsOf(e));
        return "prevent-default";
      }
      if (e.phase === "up" || e.phase === "cancel") {
        dragging = false;
        ring.mouse(LEFT_UP, guestX(e.x), guestY(e.y), e.detail ?? 1, flagsOf(e));
        return "prevent-default";
      }
      return undefined;
    });
    undo.push(offPointer);

    function wireInput(m: Mirror, canvas: Canvas): () => void {
      canvas.onPointer((e) => {
        const flags = flagsOf(e.modifiers);
        const x = guestX(e.clientX),
          y = guestY(e.clientY);
        if (e.phase === "down") {
          canvas.focus();
          if (!m.popup) focused = m;
          if (e.button === 2) ring.mouse(RIGHT_DOWN, x, y, e.detail ?? 1, flags);
          else {
            ring.mouse(LEFT_DOWN, x, y, e.detail ?? 1, flags);
            dragging = true;
          }
          return { type: "prevent-default" };
        }
        if (e.phase === "up" && e.button === 2) ring.mouse(RIGHT_UP, x, y, e.detail ?? 1, flags);
        else if (e.phase === "move" && !dragging) ring.mouse(MOVED, x, y, 0, flags);
        return undefined;
      });
      canvas.onRightClick(() => ({ type: "prevent-default" }));
      canvas.onWheel((e) => {
        const lines = e.unit === "line" ? 1 : e.unit === "page" ? 10 : 1 / 40;
        ring.scroll(
          guestX(e.clientX),
          guestY(e.clientY),
          -e.deltaY * lines,
          -e.deltaX * lines,
          -e.deltaY,
          -e.deltaX,
          e.unit === "pixel",
        );
        return { type: "prevent-default" };
      });
      canvas.onKeyStroke((e) => {
        const code = toMacKeyCode(e.code);
        if (code === null) return undefined;
        const command = e.meta || (!isMac && e.ctrl);
        const ch =
          SPECIAL[e.code] ??
          (command
            ? e.key.toLowerCase().charCodeAt(0)
            : e.key.length === 1
              ? e.key.charCodeAt(0)
              : 0);
        ring.key(code, ch || 0, e.kind === "down", flagsOf(e));
        return { type: "consume" };
      });
      return () => {};
    }

    // ── windows ──
    const desktopLeft = (m: Mirror): number => area.left + m.info.x;
    const desktopTop = (m: Mirror): number => area.top + m.info.y;

    function makeCanvas(m: Mirror): Canvas {
      const canvas = new Canvas()
        .absolute()
        .left(0)
        .top(0)
        .display("block")
        .noOutline()
        .noSelect()
        .tabIndex(0)
        .w(m.info.width)
        .h(m.info.height);
      // The guest's own title bar moves the window: never Yore's window drag.
      canvas.noDrag();
      return canvas;
    }

    function attach(m: Mirror, canvas: Canvas): void {
      const transfer = transferCanvasToWorker(
        canvas,
        Math.max(1, m.info.width),
        Math.max(1, m.info.height),
      );
      const message: PainterInbound = {
        type: "attach",
        id: m.id,
        displayPaced: transfer.displayPaced,
      };
      postCanvasToWorker(painter, transfer, message);
    }

    /** Raises the window and gives its canvas the keys. */
    function focusMirror(m: Mirror): void {
      if (!m.window || m.popup) return;
      m.window.setActive(true);
      m.canvas?.focus();
      focused = m;
    }

    function place(m: Mirror): void {
      const { info } = m;
      if (m.popup) {
        m.canvas
          ?.left(desktopLeft(m))
          .top(desktopTop(m))
          .w(info.width)
          .h(info.height)
          .display(info.visible ? "block" : "none")
          .opacity(info.alpha);
        return;
      }
      const window = m.window;
      if (!window) return;
      if (!info.minimized) m.restoring = false;
      m.canvas?.w(info.width).h(info.height).opacity(info.alpha);
      // A window nobody can see has no laid-out body to size: size it once
      // it shows again (onSuspendedChange).
      wlog(
        "place",
        m.id,
        `visible=${String(info.visible)} minimized=${String(info.minimized)}`,
        windowState(window),
      );
      m.stale = window.isSuspended();
      if (!m.stale) {
        try {
          window.setBodySize(info.width, info.height);
          window.setGeometry({ left: desktopLeft(m), top: desktopTop(m) });
        } catch (error) {
          // Not laid out yet: a restore from the taskbar is still revealing
          // it. The guest's next update (it orders the window in) sizes it.
          m.stale = true;
          wlog("not sized yet", m.id, windowState(window), error);
        }
      }
      if (m === menuBar) syncMenuBar();
      else if (info.minimized) {
        // The guest minimized it (its yellow button, Window ▸ Minimize): it
        // is a minimized Yore window, kept in the taskbar with its last frame.
        // Once restored in Yore it stays shown while the guest catches up.
        if (!window.isVisible()) window.setVisibility(true);
        if (!m.restoring && !window.isMinimized()) minimizeWindow(window);
      } else if (window.isVisible() !== info.visible) window.setVisibility(info.visible);
      if (info.visible && info.restack > 0) focusMirror(m);
    }

    // The menu bar shows while the user works in this program (one of its
    // windows is active) or one of its menus is open, like the Mac's, which
    // shows only the front application's.
    let menuBarTimer: ReturnType<typeof setTimeout> | null = null;
    function programActive(): boolean {
      for (const m of mirrors.values()) {
        if (m.popup && m.info.visible) return true;
        if (m.window?.isActive()) return true;
      }
      return false;
    }
    function syncMenuBar(): void {
      if (menuBarTimer) clearTimeout(menuBarTimer);
      // Focus moves between this program's windows through a moment where none
      // is active: decide a beat later, so the bar does not flicker.
      menuBarTimer = setTimeout(() => {
        menuBarTimer = null;
        const bar = menuBar?.window;
        if (!bar || !menuBar) return;
        const want = menuBar.info.visible && programActive();
        if (bar.isVisible() !== want) bar.setVisibility(want);
      }, 120);
    }

    function mountPopup(m: Mirror): void {
      const canvas = makeCanvas(m).pointerEvents("auto");
      m.canvas = canvas;
      popups.child(canvas);
      attach(m, canvas);
      m.unwire = wireInput(m, canvas);
      place(m);
    }

    function mountWindow(m: Mirror): void {
      const lead = m.info.level === MENU_BAR_LEVEL;
      if (lead) menuBar = m;
      void mountToolkitWindow(
        {
          app: "champagne",
          group,
          title: `champagne-${group}-${String(m.id)}`,
          label: opts.app.name,
          width: Math.max(1, m.info.width),
          height: Math.max(1, m.info.height),
          noResize: true,
          noMaximize: true,
          minimized: true,
          // The guest's Aqua frame is the frame; its buttons act in the guest.
          noTitlebar: true,
        },
        (window) => {
          m.window = window;
          const view = buildGuestView(window);
          const canvas = makeCanvas(m);
          view.host.child(canvas);
          m.canvas = canvas;
          // Transfer at once: the painter may already hold this window's frame.
          attach(m, canvas);
          return view;
        },
      ).then(({ win }) => {
        if (m.dead || exited) {
          void closeWindow(win);
          return;
        }
        if (!lead) {
          // Only the program closes its own windows (its close button, ⌘W):
          // the window system cannot ask a guest to close one window yet, so
          // Yore's Close brings it to the front instead.
          win.onCloseRequest(() => {
            focusMirror(m);
          });
        }
        onWindowClose(win, () => {
          // Closed from Yore anyway (the taskbar's Close on the group): the
          // menu bar ends the program; another window stops being shown.
          retire(m);
          if (lead) {
            if (!exited) void quit();
          } else {
            dismissed.add(m.id);
            toPainter({ type: "detach", id: m.id });
          }
        });
        win.appearance({
          clientDecorated: true,
          independentStack: true,
          detached: true,
          group,
          groupLead: lead,
          taskLabel: opts.app.name,
        });
        win.onActiveChange(() => {
          syncMenuBar();
        });
        // Restored from the taskbar while the guest still has it minimized:
        // ask the guest for it back, as clicking its Dock tile does.
        win.onSuspendedChange((suspended) => {
          wlog(
            "suspended",
            m.id,
            suspended,
            windowState(win),
            `guest minimized=${String(m.info.minimized)}`,
          );
          if (suspended) return;
          if (m.info.minimized && !m.restoring && !win.isMinimized()) {
            log("restore", m.id);
            m.restoring = true;
            ring.restore(m.id);
          }
          if (m.stale) place(m);
        });
        if (m.canvas) m.unwire = wireInput(m, m.canvas);
        showWindowGroup(win, { bringToFront: m.info.visible });
        place(m);
        if (!m.info.visible && !m.info.minimized) win.setVisibility(false);
        else if (!lead) focusMirror(m);
      });
    }

    function retire(m: Mirror): void {
      m.dead = true;
      m.unwire?.();
      m.unwire = null;
      mirrors.delete(m.id);
      if (m === menuBar) menuBar = null;
    }

    function closeMirror(m: Mirror): void {
      const window = m.window;
      retire(m);
      if (focused === m) {
        // The keys go on to the newest window still showing (a panel that
        // replaced a sheet, the document under a closed dialog).
        focused = null;
        const next = [...mirrors.values()]
          .reverse()
          .find((o) => !o.popup && o !== menuBar && o.window && o.info.visible);
        if (next) focusMirror(next);
      }
      toPainter({ type: "detach", id: m.id });
      if (m.popup) m.canvas?.dispose();
      else if (window) void closeWindow(window);
    }

    function onWindowInfo(info: WindowInfo): void {
      if (dismissed.has(info.id)) return;
      let m = mirrors.get(info.id);
      if (!m) {
        if (!info.visible && !info.framed) return; // nothing to show yet
        m = {
          id: info.id,
          popup: info.level >= POPUP_LEVEL,
          info,
          window: null,
          canvas: null,
          dead: false,
          stale: false,
          restoring: false,
          unwire: null,
        };
        mirrors.set(info.id, m);
        log("window", info.id, "level", info.level, `${String(info.width)}x${String(info.height)}`);
        if (m.popup) mountPopup(m);
        else mountWindow(m);
        return;
      }
      m.info = info;
      place(m);
      if (m.popup) syncMenuBar();
    }

    painter.onmessage = (event: MessageEvent<PainterOutbound>) => {
      const message = event.data;
      if (message.type === "window") onWindowInfo(message.info);
      else if (message.type === "close") {
        dismissed.delete(message.id); // the guest window is gone: its id may come back
        const m = mirrors.get(message.id);
        if (m) closeMirror(m);
      } else {
        const m = mirrors.get(message.id);
        if (m?.canvas) commitCanvasWorkerFrame(m.canvas);
        if (!ready && m && !m.popup && m.info.level !== MENU_BAR_LEVEL) {
          ready = true;
          opts.onReady(performance.now() - started);
        }
      }
    };

    // ── engine ──
    function finish(status: number, message: string | null): void {
      if (exited) return;
      exited = true;
      offPointer();
      for (const m of mirrors.values()) closeMirror(m);
      popups.dispose();
      engine.terminate();
      painter.terminate();
      void lock.release();
      log("exit", status, message ?? "");
      log("volume calls", JSON.stringify(volumes.counts));
      volumePort.port1.close();
      opts.onExit(status, message);
      resolveExit();
    }

    engine.onmessage = (event: MessageEvent<EngineMessage>) => {
      const message = event.data;
      if (message.type === "stderr") {
        stderr.push(message.text);
        if (stderr.length > 200) stderr.shift();
        log(message.text);
      } else if (message.type === "progress") {
        opts.onStatus({ text: "Getting Mac OS X ready", done: message.done, total: message.total });
      } else if (message.type === "mark") {
        if (message.label === "ready") opts.onStatus({ text: `Starting ${opts.app.name}` });
      } else if (message.type === "overlay") {
        opts.onOverlay(message.changes);
      } else if (message.type === "exit") {
        const failure =
          message.status === 0 ? null : (stderr.at(-1) ?? `exit status ${String(message.status)}`);
        finish(message.status, failure);
      }
    };
    engine.onerror = (event) => {
      finish(125, event.message || "The engine stopped");
    };
    // Without the painter no window can be drawn: end the program and say so.
    painter.onerror = (event) => {
      finish(125, `The window painter stopped (${event.message || "no reason given"})`);
    };

    markChampagneRootLaunched(opts.root.version);
    // An older image's pieces are dead weight now (this session holds the lock).
    void pruneChampagneRootCaches(opts.root.cache).catch((error: unknown) => {
      log("could not prune old piece caches:", error);
    });
    opts.onStatus({ text: "Getting Mac OS X ready" });
    const boot: EngineBoot = {
      type: "boot",
      root: opts.root.url,
      rootCache: opts.root.cache,
      ...(opts.prefetch ? { prefetch: opts.prefetch } : {}),
      seed: opts.overlay.length ? null : opts.root.seed,
      overlay: opts.overlay,
      arguments: [
        "--root",
        "/guest",
        "--overlay",
        "/overlay",
        "--window",
        opts.app.path,
        ...(opts.document ? ["/Volumes/Yore" + opts.document] : []),
      ],
      // localStorage["yore.champagne.log"]="task,sched" turns on the kernel's
      // log categories (the fork's docs/development.md, CHAMPAGNE_LOG); its
      // lines appear with the debug flag's.
      env: logCategories() ? { CHAMPAGNE_LOG: logCategories() ?? "" } : {},
      port: channel.port1,
      input: ring.buffer,
      volumes: volumes.config,
      width,
      height,
    };
    engine.postMessage(boot, [channel.port1, volumePort.port2]);

    async function quit(): Promise<void> {
      if (exited) return exitedPromise;
      ring.end();
      const timer = setTimeout(() => {
        finish(0, null);
      }, QUIT_GRACE_MS);
      await exitedPromise;
      clearTimeout(timer);
    }

    return {
      app: opts.app,
      notify(paths) {
        if (!exited && paths.length) pushChanges(volumeChanges, 0, paths);
      },
      front() {
        for (const m of mirrors.values())
          if (m.window && m.info.visible && !m.popup) m.window.setActive(true);
      },
      quit,
    };
  } catch (error) {
    for (const step of undo.reverse()) step();
    throw error;
  }
}
