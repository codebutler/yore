// A standalone app's window root (`DesktopRootHost`): every top-level Yore
// window is a borderless OS window of its own, wearing only the Yore frame.
//
// The host keeps the two in step and decides nothing. Yore's frame state
// (minimized, maximized, shown, its size and title, its hit regions) is
// carried to the OS window; what the OS does to a window (the Dock minimizes
// it, the user drags or resizes it, it gains or loses the key window) is
// handed to the window system, whose policy answers it as it answers the
// same act on the desktop: focus raises the window, a close request closes
// it with its prompts, and leaving the app paints every window inactive.
//
// Window policy is the window system's (`.claude/rules/platform-layering.md`);
// the drawing is the renderer's (`NativeWindowRenderer`).

import type {
  NativeScreenRect,
  NativeSkiaApp,
  NativeSkiaAppEvent,
  NativeSkiaWindow,
} from "../../../platform/native/skia/objects.ts";
import type {
  NativeDesktopGeometry,
  NativeWindowPlacement,
  NativeWindowRenderer,
} from "../../../platform/native/window-host/skia-window-renderer.ts";
import type { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { frameHitRegions, frameResizes } from "../../../gui/internal/window-frame/hit-regions.ts";
import type { DesktopRootHost } from "./semantic-window-mounts.ts";
import type { DesktopWindowSystem } from "./desktop-window-system.ts";
import { closeWindow, minimizeWindow, restoreWindow } from "../../windows.ts";

/** The window system's answers to what the OS did to a window. */
export interface NativeWindowPolicy {
  /** The window became the key window: it comes to the front, active. */
  activate(win: Window): void;
  /** The app has no key window any more (another app is frontmost). */
  deactivate(): void;
  /** The OS asked to close the window (the Dock, ⌘W): close it as its
   *  close box would, prompts included. */
  close(win: Window): void;
  /** The OS minimized the window (the Dock, ⌘M). */
  minimize(win: Window): void;
  /** The OS restored the minimized window (a Dock click). */
  restore(win: Window): void;
}

/** The desktop window system's policy, read when it is needed (the host is
 *  made before the runtime that owns the window system). */
export function desktopNativeWindowPolicy(windows: () => DesktopWindowSystem): NativeWindowPolicy {
  return Object.freeze({
    activate: (win: Window) => void windows().bringToFront(win),
    deactivate: () => {
      windows().deactivateDesktop();
    },
    close: (win: Window) => void closeWindow(win),
    minimize: (win: Window) => {
      minimizeWindow(win);
    },
    restore: (win: Window) => {
      restoreWindow(win);
    },
  });
}

/** What one OS window was last told, and what it last reported. */
interface WindowRecord {
  readonly win: Window;
  readonly os: NativeSkiaWindow;
  /** The OS window's place and size on the screen, points. */
  screen: NativeScreenRect;
  revision: number;
  shown: boolean;
  minimized: boolean;
  maximized: boolean;
  /** Whether this host believes the window holds the OS keyboard focus. */
  key: boolean;
  /** The frame's active state when last carried to the OS window. */
  active: boolean;
  /** Where the frame was moved while the OS owned its place (maximized or
   *  minimized): applied once it is a plain window again (a restore puts
   *  the frame back where it was before the zoom). */
  pending: { x: number; y: number } | null;
  title: string | null;
  regions: string;
  disposed: boolean;
}

/** Until a window says which display the app is on. */
const FALLBACK_DESKTOP: NativeDesktopGeometry = Object.freeze({
  width: 1280,
  height: 800,
  scale: 2,
});

const PROVISIONAL_SIZE = { width: 320, height: 200 } as const;

export interface NativeWindowHost extends DesktopRootHost {
  /** Reads the OS windows' events, hands them on, and brings every OS window
   *  in step with its frame, then draws. Call once per frame. */
  pump(): void;
  /** The OS window that realizes `win`, or null. */
  nativeWindow(win: Window): NativeSkiaWindow | null;
  /** The usable part of the app's display, which the windows are placed on. */
  desktop(): NativeDesktopGeometry;
  /** Hears the desktop change size. */
  onDesktopChange(listener: () => void): () => void;
  /** The window keys go to, or the last one opened. */
  keyWindow(): Window | null;
  /** Every window still open, oldest first. */
  windows(): Window[];
  /** Closes every OS window. */
  dispose(): void;
}

export function createNativeWindowHost(
  app: NativeSkiaApp,
  render: NativeWindowRenderer,
  policy: NativeWindowPolicy,
  options: { readonly revealReady?: () => Promise<void> } = {},
): NativeWindowHost {
  const records = new Map<Window, WindowRecord>();
  const byOs = new Map<NativeSkiaWindow, WindowRecord>();
  let desktop = FALLBACK_DESKTOP;
  /** The screen point the desktop's (0, 0) is: the display's usable origin. */
  let origin: { x: number; y: number } | null = null;
  const desktopListeners = new Set<() => void>();
  let focused: Window | null = null;
  /** What this pump's events did: the OS took the key window from one of
   *  ours (a field, as the events are read in helpers). */
  const batch = { focusLost: false };
  let disposed = false;

  function adoptDisplay(os: NativeSkiaWindow) {
    if (origin) return;
    const display = os.displayBounds();
    origin = { x: display.usable.x, y: display.usable.y };
    desktop = Object.freeze({
      width: display.usable.width,
      height: display.usable.height,
      scale: display.scale,
    });
    render.desktopChanged();
    for (const listener of desktopListeners) listener();
  }

  function at(): { x: number; y: number } {
    return origin ?? { x: 0, y: 0 };
  }

  function setRect(record: WindowRecord, rect: NativeScreenRect) {
    const next = {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.max(1, Math.ceil(rect.width)),
      height: Math.max(1, Math.ceil(rect.height)),
    };
    const was = record.screen;
    if (
      next.x === was.x &&
      next.y === was.y &&
      next.width === was.width &&
      next.height === was.height
    )
      return;
    record.screen = next;
    record.os.setRect(next);
  }

  function placement(record: () => WindowRecord): NativeWindowPlacement {
    return {
      position() {
        const { screen } = record();
        return { left: screen.x - at().x, top: screen.y - at().y };
      },
      moveTo(left, top) {
        const current = record();
        if (current.disposed) return;
        const x = left + at().x;
        const y = top + at().y;
        // A maximized or minimized window's place is the OS's until it is
        // a plain window again.
        const state = windowSystem(current.win).frameMounted()
          ? windowSystem(current.win).frameState()
          : null;
        if (state?.maximized || state?.minimized) {
          current.pending = { x, y };
          return;
        }
        current.pending = null;
        setRect(current, { ...current.screen, x, y });
      },
    };
  }

  function forget(record: WindowRecord) {
    if (record.disposed) return;
    record.disposed = true;
    records.delete(record.win);
    byOs.delete(record.os);
    if (focused === record.win) focused = null;
    record.os.dispose();
  }

  function mountWindow(win: Window) {
    if (disposed) throw new Error("The native window host is disposed");
    const resizable = frameResizes(win);
    const os = app.createWindow({
      ...PROVISIONAL_SIZE,
      borderless: true,
      resizable,
      hidden: true,
    });
    let record: WindowRecord | undefined;
    try {
      adoptDisplay(os);
      const status = os.poll();
      const created: WindowRecord = {
        win,
        os,
        screen: os.screenRect(),
        revision: status.revision,
        shown: false,
        minimized: false,
        maximized: false,
        key: false,
        active: false,
        pending: null,
        title: null,
        regions: "",
        disposed: false,
      };
      record = created;
      records.set(win, created);
      byOs.set(os, created);
      const mounted = render.mount(
        win,
        windowSystem(win).frameId(),
        os,
        placement(() => created),
      );
      win.own(() => {
        forget(created);
      });
      return mounted;
    } catch (error) {
      if (record) forget(record);
      else os.dispose();
      throw error;
    }
  }

  /** Carries what the OS did to a window to the window system. */
  function osEvent(record: WindowRecord, event: NativeSkiaAppEvent) {
    const v = event.values;
    const kind = v[0];
    const { win } = record;
    switch (kind) {
      case 1:
        policy.close(win);
        return;
      case 11:
        focused = win;
        record.key = true;
        render.input(win, event);
        if (!windowSystem(win).frameState().active) policy.activate(win);
        return;
      case 10:
        if (focused === win) {
          focused = null;
          batch.focusLost = true;
        }
        record.key = false;
        render.input(win, event);
        return;
      case 28: {
        const x = v[2];
        const y = v[3];
        if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y))
          record.screen = { ...record.screen, x, y };
        render.moved(win);
        return;
      }
      case 29:
        if (record.minimized) return;
        record.minimized = true;
        if (!windowSystem(win).frameState().minimized) policy.minimize(win);
        return;
      case 31:
        if (record.minimized) {
          record.minimized = false;
          if (windowSystem(win).frameState().minimized) policy.restore(win);
        } else if (record.maximized) {
          record.maximized = false;
          if (windowSystem(win).frameState().maximized)
            windowSystem(win).applyFrameState({ maximized: false });
        }
        return;
      case 30:
        record.maximized = true;
        if (!windowSystem(win).frameState().maximized)
          windowSystem(win).applyFrameState({ maximized: true });
        return;
      case 32:
      case 33:
      case 34:
        return;
      default:
        render.input(win, event);
    }
  }

  /** The OS window's size changed (or its scale): the frame takes it. */
  function observeSize(record: WindowRecord) {
    const status = record.os.poll();
    if (status.revision === record.revision) return;
    record.revision = status.revision;
    const { width, height } = status.geometry.geometry;
    record.screen = { ...record.screen, width: Math.round(width), height: Math.round(height) };
    render.resized(record.win, status);
    if (width > 0 && height > 0 && windowSystem(record.win).frameMounted()) {
      const frame = record.win.frame();
      if (
        Math.ceil(frame.width) !== Math.round(width) ||
        Math.ceil(frame.height) !== Math.round(height)
      )
        record.win.setGeometry({ width, height });
    }
  }

  /** Carries the frame's state to its OS window. */
  function reconcile(record: WindowRecord) {
    const { win, os } = record;
    if (!windowSystem(win).frameMounted()) return;
    const state = windowSystem(win).frameState();
    if (state.minimized !== record.minimized) {
      record.minimized = state.minimized;
      if (state.minimized) os.minimize();
      else os.restore();
    } else if (!state.minimized && state.maximized !== record.maximized) {
      record.maximized = state.maximized;
      if (state.maximized) os.maximize();
      else os.restore();
    }
    if (!state.minimized && !state.maximized) {
      const frame = win.frame();
      const place = record.pending ?? record.screen;
      record.pending = null;
      if (frame.width > 0 && frame.height > 0)
        setRect(record, { x: place.x, y: place.y, width: frame.width, height: frame.height });
    }
    const title = win.label();
    if (title !== record.title) {
      record.title = title;
      os.setTitle(title);
    }
    const regions = frameHitRegions(win);
    const key = JSON.stringify(regions);
    if (key !== record.regions) {
      record.regions = key;
      os.setHitRegions(regions);
    }
    const shown = state.visible && !state.closed;
    if (shown !== record.shown) {
      record.shown = shown;
      if (shown) os.show();
      else if (!state.minimized) os.hide();
    }
    // Yore activated the window (a new window, a close that activates the
    // one behind): it becomes the key window. Only on the change: a dialog
    // keeps its owner painted active beside it, and asking for both would
    // pass the key window back and forth for ever.
    if (shown && !state.minimized) {
      const activated = state.active && !record.active;
      record.active = state.active;
      if (activated && !record.key) {
        record.key = true;
        focused = win;
        os.focus();
      }
    }
  }

  function pump() {
    if (disposed) return;
    const events = app.events();
    const closing = events.some((event) => event.values[0] === 1 && event.window !== null);
    for (const event of events) {
      if (event.window === null) {
        // The quit that follows the last window's close request is that
        // request's: the window's close (and its prompt) decides. A quit of
        // its own (the app menu) closes every window the same way.
        if (event.values[0] === 1 && !closing)
          for (const record of records.values()) policy.close(record.win);
        continue;
      }
      const record = byOs.get(event.window);
      if (!record || record.disposed) continue;
      osEvent(record, event);
    }
    // Losing the key window to another of the app's windows hands it over in
    // the same batch; losing it with no window of ours gaining it is the app
    // going to the background. A key window that closed lost nothing: the
    // window system has already activated the one behind it.
    if (batch.focusLost && focused === null) policy.deactivate();
    batch.focusLost = false;
    for (const record of records.values()) {
      observeSize(record);
      reconcile(record);
    }
    for (const record of records.values()) render.draw(record.win);
  }

  return {
    mountWindow,
    attachWindow() {},
    revealReady: options.revealReady ?? (() => Promise.resolve()),
    pump,
    nativeWindow: (win) => records.get(win)?.os ?? null,
    desktop: () => desktop,
    onDesktopChange(listener) {
      desktopListeners.add(listener);
      return () => {
        desktopListeners.delete(listener);
      };
    },
    keyWindow() {
      if (focused && records.has(focused)) return focused;
      return [...records.keys()].at(-1) ?? null;
    },
    windows: () => [...records.keys()],
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const record of records.values()) forget(record);
      desktopListeners.clear();
    },
  };
}
