// The app-worker runtime under the real registry (#1973 § 7): a retired
// worker's late shutdown work cannot touch the app's replacement, and a load
// hands back an instance whose published methods already exist.

import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../../../gui/widget-kernel.ts";
import { Window, windowSystem } from "../../../../gui/internal/widgets/window.ts";
import { createAppRuntime } from "../app-runtime.ts";
import type { AppFactoryContext, AppManifest, AppProcessScope } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import type { AppVfs } from "../../../files/internal/vfs-instance.ts";
import type { AppWorkerHandle } from "./app-worker-client.ts";

const FIXTURE_ENTRY = new URL("./app-worker.fixture.ts", import.meta.url).href;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function workerRegistry(): Map<string, AppWorkerHandle> {
  return (globalThis as { yoreAppWorkers?: { handles: Map<string, AppWorkerHandle> } })
    .yoreAppWorkers!.handles;
}

function runtimeHarness() {
  const renderer = new RecordingRenderer();
  const catalog: Record<string, AppManifest> = {
    fixture: {
      label: "Fixture",
      kind: "app",
      module: () => Promise.reject(new Error("the fixture runs in a worker")),
      worker: FIXTURE_ENTRY,
    },
  };
  const factoryContext = (scope: AppProcessScope): AppFactoryContext =>
    Object.freeze({
      appId: scope.appId,
      windows: Object.freeze({
        mount: async (manifest: WindowManifest) => {
          const existing = scope.windows().find((w) => w.getTitle() === manifest.title);
          if (existing && manifest.singleton) return existing;
          const win = new Window({ frame: { name: manifest.title } });
          win.mount(renderer, `desktop:${manifest.title}`);
          windowSystem(win).reveal(false);
          const release = scope.ownWindow(win);
          win.own(() => queueMicrotask(release));
          await manifest.setup?.(win);
          return win;
        },
        windows: () => scope.windows(),
        frontmost: () => scope.windows()[0] ?? null,
        show: () => {},
        hide: () => {},
        close: async () => true,
        onBeforeClose: () => () => {},
      }),
      vfs: Object.freeze({}) as AppVfs,
      catalog: Object.freeze({ list: () => [] }),
      content: Object.freeze({ readText: async () => "" }),
      urls: Object.freeze({
        openHttp: async () =>
          Object.freeze({ disposition: "delegated" as const, target: "external-os" as const }),
      }),
      lifecycle: Object.freeze({ onSuspend: () => () => {} }),
    });
  const runtime = createAppRuntime({
    catalog,
    events: {
      processesChanged: () => {},
      servicesChanged: () => {},
      onWindowClosed: () => () => {},
    },
    scheduling: {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (t) => clearInterval(t as ReturnType<typeof setInterval>),
      scheduleFrame: (fn) => {
        const t = setTimeout(() => fn(performance.now()), 16);
        return () => clearTimeout(t);
      },
    },
    windows: { showHideMilliseconds: 0, close: async () => true },
    createFactoryContext: (scope) => factoryContext(scope),
    loadDevelopmentHost: async () => {
      throw new Error("no development host in this harness");
    },
  });
  return { runtime };
}

test("a retired worker's late kill does not end the app's replacement, and a load is ready", async () => {
  const { runtime } = runtimeHarness();
  try {
    const app = (await runtime.loadAppModule("fixture")) as Record<string, () => Promise<unknown>>;
    expect(typeof app.armLateKill).toBe("function");
    await app.armLateKill!();
    await runtime.openApp("fixture");
    const first = workerRegistry().get("fixture")!;
    expect(first.alive).toBe(true);
    const window = runtime.appWindows("fixture")[0]!;
    // The user closes the window: the record is swept at once, the old
    // worker's onQuit keeps running (150 ms, then killApp by id).
    window.dispose();
    await sleep(0);
    runtime.maybeQuit("fixture");
    expect(runtime.appWindows("fixture")).toHaveLength(0);
    // The replacement launches while the old shutdown is still in flight.
    await runtime.openApp("fixture");
    const second = workerRegistry().get("fixture")!;
    expect(second).not.toBe(first);
    expect(second.alive).toBe(true);
    await sleep(600);
    expect(second.alive).toBe(true);
    expect(first.alive).toBe(false);
    expect(runtime.appWindows("fixture")).toHaveLength(1);
  } finally {
    await runtime.dispose();
  }
}, 60_000);
