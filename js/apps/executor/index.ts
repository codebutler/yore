// Executor — classic Mac OS API reimplementation (Executor 2000, vendored
// under vendor/executor/) running in a single cb-window. Toolkit app:
// index.ts (lifecycle, DOM-free), view.ts (the black stage host, DOM-free),
// executor-window.ts (the DOM driver behind the view's `.hostEl()` host —
// canvas, engine boot, IDBFS persistence, teardown).

import { toolkitApp } from "../../gui-app.ts";
import { buildExecutorView } from "./view.ts";
import { createExecutorDriver, type ExecutorDriver } from "./executor-window.ts";

export function create() {
  // Held in the create() closure (not module-level) so onQuit can tear the
  // engine down even after the registry drops the singleton window — same
  // reasoning as DOOM/DOSBox.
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
