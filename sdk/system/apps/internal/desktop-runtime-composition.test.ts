import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { recordingWindowEnvironment as recordingEnvironment } from "../../../gui/test-environment.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type { UiScheduler } from "../../../platform/ui-environment.ts";
import { APP_TABLE } from "../../../../shell/app-table.ts";
import { manifest as nativeCalcReference } from "../../../../apps/calc/manifest.ts";
const APPS = { ...APP_TABLE, calc: nativeCalcReference };
import type { AppRuntimeScheduling } from "./app-runtime.ts";
import { createDesktopAppRuntime } from "./desktop-runtime-composition.ts";
import {
  createSemanticWindowMounts,
  environmentDesktopWindowComposition,
} from "../../windows/internal/semantic-window-mounts.ts";
import type { WindowClosedSettlement } from "../../windows/internal/window-close-events.ts";
import { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import type { AppVfs } from "../../files/internal/vfs-instance.ts";

type RuntimeTimer = ReturnType<typeof setTimeout>;
const unusedVfs = Object.freeze({}) as AppVfs;

class RuntimeScheduler {
  readonly #scheduler: UiScheduler;
  readonly #timers = new Map<number, () => void>();
  readonly #frames = new Set<() => void>();
  #next = 0;

  constructor(scheduler: UiScheduler) {
    this.#scheduler = scheduler;
  }

  readonly scheduling: AppRuntimeScheduling = {
    setTimeout: (callback, milliseconds) => {
      const id = ++this.#next;
      const cancel = this.#scheduler.delay(milliseconds, () => {
        this.#timers.delete(id);
        callback();
      });
      this.#timers.set(id, cancel);
      return id as RuntimeTimer;
    },
    clearTimeout: (timer) => {
      this.#cancel(timer);
    },
    setInterval: (callback, milliseconds) => {
      const id = ++this.#next;
      const tick = () => {
        if (!this.#timers.has(id)) return;
        callback();
        if (this.#timers.has(id)) this.#timers.set(id, this.#scheduler.delay(milliseconds, tick));
      };
      this.#timers.set(id, this.#scheduler.delay(milliseconds, tick));
      return id as RuntimeTimer;
    },
    clearInterval: (timer) => {
      this.#cancel(timer);
    },
    scheduleFrame: (callback) => {
      let active = true;
      let cancelNative = () => {};
      const cancel = () => {
        if (!active) return;
        active = false;
        this.#frames.delete(cancel);
        cancelNative();
      };
      cancelNative = this.#scheduler.frame((time) => {
        if (!active) return;
        active = false;
        this.#frames.delete(cancel);
        callback(time);
      });
      this.#frames.add(cancel);
      return cancel;
    },
  };

  get pending(): number {
    return this.#timers.size + this.#frames.size;
  }

  #cancel(timer: RuntimeTimer): void {
    const id = timer as number;
    this.#timers.get(id)?.();
    this.#timers.delete(id);
  }
}

function countCurrentKind(node: WidgetNode, kind: WidgetNode["kind"]): number {
  let count = node.kind === kind ? 1 : 0;
  for (const child of node.childNodes) count += countCurrentKind(child, kind);
  return count;
}

test("pure desktop and headless network imports install no environment, listener, or timer", async () => {
  const probe = String.raw`
    const originalAdd = EventTarget.prototype.addEventListener;
    const originalTimeout = globalThis.setTimeout;
    const originalInterval = globalThis.setInterval;
    let listeners = 0, timers = 0;
    EventTarget.prototype.addEventListener = function (...args) {
      listeners++;
      return originalAdd.apply(this, args);
    };
    globalThis.setTimeout = function (...args) { timers++; return originalTimeout(...args); };
    globalThis.setInterval = function (...args) { timers++; return originalInterval(...args); };
    try {
      const { recordingEnvironment } = await import("./sdk/gui/test-environment.ts");
      const { desktopEnvironment, installDesktopEnvironment } = await import("./sdk/system/environment/internal/ui-environment.ts");
      const host = recordingEnvironment();
      const uninstall = installDesktopEnvironment(host.environment);
      listeners = 0; timers = 0;
      try {
        await Promise.all([
          import("./sdk/system/apps/internal/desktop-runtime-composition.ts"),
          import("./sdk/system/windows/internal/semantic-window-mounts.ts"),
          import("./sdk/system/windows/internal/toolkit-app.ts"),
          import("./sdk/system/vnet/internal/guest-services.ts"),
          import("./sdk/system/vnet/internal/proxy/index.ts"),
        ]);
        if (desktopEnvironment() !== host.environment)
          throw new Error("pure composition replaced the selected environment");
        if (listeners !== 0 || timers !== 0) throw new Error(JSON.stringify({ listeners, timers }));
      } finally {
        uninstall();
        host.environment.dispose();
      }
      process.exit(0);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  `;
  // A synchronous child can spin a Bun parallel test worker after the child exits.
  const { stderr } = await promisify(execFile)(process.execPath, ["-e", probe], {
    cwd: import.meta.dir + "/../../../..",
    encoding: "utf8",
    timeout: 5_000,
    killSignal: "SIGKILL",
  });
  expect(stderr).toBe("");
});

test("the full catalog opens, hides, quits, and recreates Calculator in Recording", async () => {
  const host = recordingEnvironment();
  const runtimeScheduler = new RuntimeScheduler(host.scheduler);
  const closed = new Set<(settlement: WindowClosedSettlement) => void>();
  const beforeClose = new Map<Window, Set<() => void>>();
  const windowSystem = new DesktopWindowSystem(host.scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: (settlement) => {
      for (const callback of closed) callback(settlement);
    },
  });
  const mounts = createSemanticWindowMounts(
    environmentDesktopWindowComposition(host.environment),
    windowSystem,
    (error) => {
      throw error;
    },
  );
  const close = async (window: Window) => {
    const callbacks = beforeClose.get(window);
    beforeClose.delete(window);
    for (const callback of callbacks ?? []) callback();
    return windowSystem.close(window);
  };
  const runtime = createDesktopAppRuntime({
    catalog: APPS,
    vfs: unusedVfs,
    events: {
      processesChanged: () => {},
      servicesChanged: () => {},
      onWindowClosed: (callback) => {
        closed.add(callback);
        return () => closed.delete(callback);
      },
    },
    scheduling: runtimeScheduler.scheduling,
    windows: { showHideMilliseconds: 500, close },
    appContext: {
      assets: host.environment.services.assets,
      openHttp: () =>
        fixturePromise(() =>
          Object.freeze({
            disposition: "unavailable" as const,
            reason: "web-content-unavailable" as const,
          }),
        ),
    },
    appWindows: {
      mounts,
      windowSystem,
      show: (window) => windowSystem.show(window),
      hide: (window) => {
        windowSystem.hide(window);
      },
      close,
      onBeforeClose: (window, callback) => {
        let callbacks = beforeClose.get(window);
        if (!callbacks) beforeClose.set(window, (callbacks = new Set()));
        callbacks.add(callback);
        return () => {
          callbacks.delete(callback);
          if (callbacks.size === 0) beforeClose.delete(window);
        };
      },
    },
    loadDevelopmentHost: () => {
      return fixturePromise(() => {
        throw new Error("The production Calculator lifecycle does not load the HMR host");
      });
    },
  });

  expect(Object.keys(runtime.APPS)).toEqual(Object.keys(APPS));
  const first = await runtime.loadAppModule("calc");
  expect(host.environment.mountedRoots).toBe(0);

  await runtime.openApp("calc");
  expect(await runtime.loadAppModule("calc")).toBe(first);
  expect(host.environment.mountedRoots).toBe(1);
  expect(windowSystem.windows()).toHaveLength(1);
  const firstWindow = windowSystem.windows()[0];
  expect(firstWindow.lifecycle).toBe("mounted");
  expect(firstWindow.frameState()).toMatchObject({
    closed: false,
    minimized: false,
    visible: true,
  });
  expect(countCurrentKind(firstWindow, "button")).toBe(19);
  expect(
    requireFixture(
      host.renderer.mounts.at(-1),
      "desktop-runtime-composition.test.ts:226: expected host.renderer.mounts.at(-1)",
    ).root.id,
  ).toBe(firstWindow.frameId());
  expect(runtime.listRunningProcesses().find(({ id }) => id === "calc")).toMatchObject({
    id: "calc",
    windowCount: 1,
  });

  first.hide?.();
  expect(firstWindow.frameState()).toMatchObject({ closed: true, visible: false });
  {
    const quit = runtime.quitApp("calc");
    await new Promise<void>((resolve) => setImmediate(resolve));
    host.scheduler.advance(500);
    await quit;
  }
  expect(firstWindow.lifecycle).toBe("disposed");
  expect(host.environment.mountedRoots).toBe(0);
  expect(windowSystem.windows()).toEqual([]);
  expect(runtime.listRunningProcesses().some((process) => process.id === "calc")).toBe(false);

  await runtime.openApp("calc");
  const second = await runtime.loadAppModule("calc");
  const secondWindow = windowSystem.windows()[0];
  expect(second).not.toBe(first);
  expect(secondWindow).not.toBe(firstWindow);
  expect(secondWindow.lifecycle).toBe("mounted");
  expect(host.environment.mountedRoots).toBe(1);
  expect(countCurrentKind(secondWindow, "button")).toBe(19);

  {
    const quit = runtime.quitApp("calc");
    await new Promise<void>((resolve) => setImmediate(resolve));
    host.scheduler.advance(500);
    await quit;
  }
  expect(secondWindow.lifecycle).toBe("disposed");
  expect(host.environment.mountedRoots).toBe(0);
  expect(windowSystem.windows()).toEqual([]);
  expect(beforeClose.size).toBe(0);
  expect(runtimeScheduler.pending).toBe(0);
  expect(host.scheduler.pending).toBe(0);
  expect(host.renderer.unmounts).toHaveLength(2);

  {
    expect(runtime.dispose()).resolves.toBeUndefined();
    await Promise.resolve();
  }
  expect(() => {
    mounts.dispose();
  }).not.toThrow();
  expect(() => {
    windowSystem.dispose();
  }).not.toThrow();
  expect(() => {
    host.environment.dispose();
  }).not.toThrow();
});
