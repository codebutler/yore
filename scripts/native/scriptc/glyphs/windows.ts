import { Window } from "../../../../sdk/gui/window.ts";
import type { UiEnvironment, UiMount } from "../../../../sdk/platform/ui-environment.ts";
import { windowSystem } from "../../../../sdk/gui/internal/window-system.ts";
import { DesktopWindowSystem } from "../../../../sdk/system/windows/internal/desktop-window-system.ts";
import {
  clearWindowPolicyState,
  setWindowCloseAction,
} from "../../../../sdk/system/windows/internal/window-policy-state.ts";
import type {
  ToolkitAppContext,
  ToolkitWindowManifest,
} from "../../../../sdk/system/windows/toolkit.ts";

/** One native peer owns one ordinary toolkit window. App policy stays in its factory. */
export function createSingleAppWindows(appId: string, environment: UiEnvironment) {
  let disposed = false;
  let pending: Promise<Window> | null = null;
  const mounts = new Map<Window, UiMount>();
  const beforeClose = new Map<Window, Set<() => void>>();
  const system = new DesktopWindowSystem(environment.services.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing(win) {
      for (const callback of beforeClose.get(win) ?? []) callback();
    },
    windowClosed() {},
  });
  function assertOwned(win: Window): void {
    if (disposed || !mounts.has(win)) throw new Error("Window is not owned by this native host");
  }
  async function mount(manifest: ToolkitWindowManifest): Promise<Window> {
    if (disposed) throw new Error("Native window host is disposed");
    if (manifest.app !== appId) throw new Error("Application window ownership mismatch");
    // This host has no document chrome: refuse a document window, never drop it.
    if (manifest.document != null)
      throw new Error("Document windows are not supported in the native single-app host");
    const existing = mounts.keys().next().value;
    if (existing) {
      if (!manifest.singleton) throw new Error("Native single-app host admits one window");
      return existing;
    }
    if (pending) return pending;
    const operation = (async () => {
      const geometry = environment.services.geometry.read();
      const win = new Window({
        frame: {
          name: manifest.title,
          label: manifest.label,
          minimized: manifest.minimized,
          noResize: manifest.noResize,
          // The native peer's OS chrome owns minimize/restore and resizing.
          noMinimize: true,
          noMaximize: true,
          noCollapse: true,
          utility: manifest.utility,
          alwaysOnTop: manifest.alwaysOnTop,
          noTaskButton: manifest.noTaskButton,
          minWidth: manifest.minWidth,
          minHeight: manifest.minHeight,
        },
      });
      let mounted: UiMount | null = null;
      try {
        mounted = environment.mount(win);
        mounts.set(win, mounted);
        win.setGeometry({ left: 0, top: 0, width: geometry.width, height: geometry.height });
        windowSystem(win).configure({ app: appId });
        setWindowCloseAction(win, manifest.onClose ?? null);
        const registration = system.register(win);
        win.own(() => {
          mounts.delete(win);
          beforeClose.delete(win);
          registration.unregister();
          clearWindowPolicyState(win);
        });
        win.own(
          windowSystem(win).onFrameEvent((event) => {
            if (event.type !== "intent") return;
            switch (event.intent.type) {
              case "activate":
                system.bringToFront(win);
                break;
              case "close":
                void system.close(win);
                break;
              case "minimize":
                system.minimize(win);
                break;
              case "collapse":
                windowSystem(win).toggleCollapse();
                break;
              case "maximize":
              case "snap-menu":
                throw new Error("Window operation unavailable in the single-peer host");
              case "key-handler-changed":
                break;
            }
          }),
        );
        manifest.setup?.(win);
        await environment.services.fonts.ready(["ui", "mono", "display"]);
        const isDisposed = () => disposed;
        if (isDisposed()) throw new Error("Native window host closed during mount");
        return win;
      } catch (error) {
        const errors: unknown[] = [error];
        try {
          win.dispose();
        } catch (cleanup) {
          errors.push(cleanup);
        }
        try {
          mounted?.dispose();
        } catch (cleanup) {
          errors.push(cleanup);
        }
        system.registration(win)?.unregister();
        mounts.delete(win);
        beforeClose.delete(win);
        clearWindowPolicyState(win);
        if (errors.length === 1) throw error;
        throw new AggregateError(errors, "Native window mount rollback failed");
      }
    })();
    pending = operation;
    try {
      return await operation;
    } finally {
      if (pending === operation) pending = null;
    }
  }
  const context: ToolkitAppContext = {
    appId,
    windows: {
      mount,
      windows: () => [...mounts.keys()],
      frontmost: () => system.frontmost(appId),
      show(win) {
        assertOwned(win);
        system.show(win);
      },
      hide(win) {
        assertOwned(win);
        system.hide(win);
      },
      async close(win) {
        assertOwned(win);
        return system.close(win);
      },
      onBeforeClose(win, callback) {
        assertOwned(win);
        let listeners = beforeClose.get(win);
        if (!listeners) beforeClose.set(win, (listeners = new Set()));
        listeners.add(callback);
        return () => {
          listeners.delete(callback);
        };
      },
    },
  };
  return {
    context,
    system,
    resize(width: number, height: number) {
      for (const win of mounts.keys()) win.setGeometry({ left: 0, top: 0, width, height });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const mounted of mounts.values()) mounted.dispose();
      system.dispose();
      beforeClose.clear();
    },
  };
}
