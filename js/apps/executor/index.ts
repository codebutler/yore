// Executor — classic Mac OS API reimplementation (Executor 2000, vendored
// under vendor/executor/) with two decoration modes (settings.ts):
//
//   frameless (default) — ROOTLESS: no screen window at all. The driver
//     boots the engine on a detached canvas and every Mac window mounts as
//     its own chromeless pc window (rootless-window.ts); the Platinum
//     menubar is a strip at the top of the desktop while Executor is
//     focused. The app has no window of its own — the guest's windows ARE
//     the app's windows (registry-tracked via mountToolkitWindow).
//   framed — the classic single 640×480 screen window (toolkitApp path);
//     also the fallback for software that draws straight to screen memory.
//
// index.ts stays lifecycle-only and DOM-free: every window handle is
// opaque, all DOM lives in executor-window.ts / rootless-window.ts.

import { toolkitApp } from "../../gui-app.ts";
import { appWindows } from "../../app-registry.js";
import { showWindowGroup } from "../../window-actions.js";
import { buildExecutorView } from "./view.ts";
import { createExecutorDriver, type ExecutorDriver } from "./executor-window.ts";
import { executorDecorations } from "./settings.ts";

function createFrameless() {
  // Held in the create() closure (not module-level) so onQuit can tear the
  // engine down even after the registry drops the record.
  let driver: ExecutorDriver | null = null;

  return {
    show(): void {
      if (!driver) {
        driver = createExecutorDriver(null); // detached canvas — no window
        void driver.boot().catch((err: unknown) => console.error("[executor] boot failed:", err));
      } else {
        // Relaunch while running: raise the Mac's window group.
        const wins = appWindows("executor");
        if (wins.length) showWindowGroup(wins[0]);
      }
    },
    hide(): void {
      /* the guest windows minimize/hide individually */
    },
    isVisible: (): boolean => !!driver,
    onQuit(): void {
      void driver?.teardown();
      driver = null;
    },
  };
}

function createFramed() {
  let driver: ExecutorDriver | null = null;

  const app = toolkitApp<{ driver: () => ExecutorDriver }>(
    {
      app: "executor",
      title: "Executor",
      singleton: true,
      // 640×480 Mac screen + 2px borders / 20px titlebar.
      width: 642,
      height: 502,
      noResize: true,
      noMaximize: true,
    },
    (chrome) => {
      const view = buildExecutorView(chrome);
      view.withHost((el) => {
        driver = createExecutorDriver(el);
      });
      return { driver: () => driver! };
    },
    {
      onShow: (inst) => {
        void inst
          .driver()
          .boot()
          .catch((err: unknown) => {
            console.error("[executor] boot failed:", err);
          });
      },
    },
  );

  return {
    ...app,
    onQuit(): void {
      void driver?.teardown();
      driver = null;
      app.onQuit();
    },
  };
}

export function create() {
  return executorDecorations() === "frameless" ? createFrameless() : createFramed();
}
