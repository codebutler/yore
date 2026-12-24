import { YoreError } from "../../../../std/errors.ts";
import { requiredProperty as requiredFixtureCapability } from "../../../../std/testing/required.ts";
import { required as requiredFixtureValue } from "../../../../std/testing/required.ts";
import { fixturePromise } from "../../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
// The app-worker runtime under the real registry (#1973 § 7): a retired
// worker's late shutdown work cannot touch the app's replacement, and a load
// hands back an instance whose published methods already exist.

import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../../../gui/widget-kernel.ts";
import { Window, windowSystem } from "../../../../gui/internal/widgets/window.ts";
import { createAppRuntime } from "../app-runtime.ts";
import { isLaunchCancellation } from "../launch-failure.ts";
import type { AppFactoryContext, AppManifest, AppProcessScope } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import type { AppVfs } from "../../../files/internal/vfs-instance.ts";
import type { AppWorkerHandle } from "./app-worker-client.ts";

const FIXTURE_ENTRY = new URL("./app-worker.fixture.ts", import.meta.url).href;
const DELAYED_ENTRY = new URL("./app-worker-delayed.fixture.ts", import.meta.url).href;
const ON_CLOSE_ENTRY = new URL("./app-worker-onclose.fixture.ts", import.meta.url).href;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function workerRegistry(): Map<string, AppWorkerHandle> {
  return requireFixture(
    (globalThis as { yoreAppWorkers?: { handles: Map<string, AppWorkerHandle> } }).yoreAppWorkers,
    "app-worker-runtime.test.ts:21: expected (globalThis as { yoreAppWorkers?: { handles: Map<string, AppWorkerHandle> } }) .yoreAppWorkers",
  ).handles;
}

function runtimeHarness(
  workerEntry = FIXTURE_ENTRY,
  readText: () => Promise<string> = () => fixturePromise(() => ""),
) {
  const deaths: Array<{ id: string; label: string; message: string }> = [];
  const launchFailures: Array<{ id: string; label: string }> = [];
  const renderer = new RecordingRenderer();
  const catalog: Record<string, AppManifest> = {
    fixture: {
      label: "Fixture",
      kind: "app",
      module: () => Promise.reject(new Error("the fixture runs in a worker")),
      worker: workerEntry,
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
          win.own(() => {
            queueMicrotask(release);
          });
          await manifest.setup?.(win);
          return win;
        },
        windows: () => scope.windows(),
        frontmost: () => scope.windows()[0] ?? null,
        show: () => {},
        hide: () => {},
        close: () => fixturePromise(() => true),
        onBeforeClose: () => () => {},
      }),
      vfs: Object.freeze({}) as AppVfs,
      catalog: Object.freeze({ list: () => [] }),
      content: Object.freeze({ readText }),
      urls: Object.freeze({
        openHttp: () =>
          fixturePromise(() =>
            Object.freeze({ disposition: "delegated" as const, target: "external-os" as const }),
          ),
      }),
      lifecycle: Object.freeze({ onSuspend: () => () => {} }),
    });
  const runtime = createAppRuntime({
    catalog,
    events: {
      processesChanged: () => {},
      servicesChanged: () => {},
      onWindowClosed: () => () => {},
      appDied: ({ id, label }, error) => void deaths.push({ id, label, message: error.message }),
      // What the reporter would show: it ignores cancellations.
      launchFailed: ({ id, label }, error) => {
        if (!isLaunchCancellation(error)) launchFailures.push({ id, label });
      },
    },
    scheduling: {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (t) => {
        clearTimeout(t);
      },
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (t) => {
        clearInterval(t);
      },
      scheduleFrame: (fn) => {
        const t = setTimeout(() => {
          fn(performance.now());
        }, 16);
        return () => {
          clearTimeout(t);
        };
      },
    },
    windows: { showHideMilliseconds: 0, close: () => fixturePromise(() => true) },
    createFactoryContext: (scope) => factoryContext(scope),
    loadDevelopmentHost: () => {
      return fixturePromise(() => {
        throw new Error("no development host in this harness");
      });
    },
  });
  return { runtime, deaths, launchFailures };
}

test("a worker app that dies is reported to the host; one that quits is not", async () => {
  const { runtime, deaths } = runtimeHarness();
  try {
    await runtime.openApp("fixture");
    await runtime.quitApp("fixture");
    await sleep(50);
    expect(deaths).toEqual([]);

    const app = (await runtime.loadAppModule("fixture")) as Record<string, () => Promise<unknown>>;
    await requiredFixtureCapability(app, "crash", "Missing fixture capability")["crash"]();
    const started = Date.now();
    while (deaths.length === 0 && Date.now() - started < 15_000) await sleep(5);
    expect(deaths).toHaveLength(1);
    expect(
      requiredFixtureValue(deaths[0], "Expected fixture value in app-worker-runtime.test.ts").id,
    ).toBe("fixture");
    expect(
      requiredFixtureValue(deaths[0], "Expected fixture value in app-worker-runtime.test.ts").label,
    ).toBe("Fixture");
    expect(
      requiredFixtureValue(deaths[0], "Expected fixture value in app-worker-runtime.test.ts")
        .message,
    ).toContain("fixture worker death");
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("a worker app whose entry cannot load is one launch failure, not a death", async () => {
  // #2870: the iOS desktop's Glyphs worker imported its entry from disk, the
  // import failed, and the Start menu dropped the rejection. One alert says so.
  const { runtime, deaths, launchFailures } = runtimeHarness(
    new URL("./missing-entry.fixture.ts", import.meta.url).href,
  );
  try {
    const failure = await runtime.openApp("fixture").then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    await sleep(50);
    expect({ deaths, launchFailures }).toEqual({
      deaths: [],
      launchFailures: [{ id: "fixture", label: "Fixture" }],
    });
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("a worker app's failed create crosses as its message, keeping the worker stack", async () => {
  const { runtime, launchFailures } = runtimeHarness(
    new URL("./app-worker-throw.fixture.ts", import.meta.url).href,
  );
  try {
    const failure = await runtime.openApp("fixture").then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("fixture create failed");
    expect((failure as Error).stack).toContain("app-worker-throw.fixture.ts");
    expect(launchFailures).toEqual([{ id: "fixture", label: "Fixture" }]);
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("a worker app's cancelled show stays a cancel across the worker", async () => {
  const { runtime, launchFailures } = runtimeHarness(
    new URL("./app-worker-cancel.fixture.ts", import.meta.url).href,
  );
  try {
    const failure = await runtime.openApp("fixture").then(
      () => null,
      (error: unknown) => error,
    );
    expect((failure as { code?: unknown }).code).toBe("CANCELLED");
    expect(launchFailures).toEqual([]);
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("a refused service call reaches a worker app as it was, its code a field and not text", async () => {
  const { runtime } = runtimeHarness(
    new URL("./app-worker-failed-call.fixture.ts", import.meta.url).href,
    () => Promise.reject(new YoreError("No such file", "ENOENT")),
  );
  try {
    const app = (await runtime.loadAppModule("fixture")) as Record<string, () => Promise<unknown>>;
    expect(
      await requiredFixtureCapability(app, "failedRead", "failedRead")["failedRead"](),
    ).toEqual({
      text: "Error: No such file",
      name: "Error",
      message: "No such file",
      code: "ENOENT",
    });
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("a retired worker's late kill does not end the app's replacement, and a load is ready", async () => {
  const { runtime } = runtimeHarness();
  try {
    const app = (await runtime.loadAppModule("fixture")) as Record<string, () => Promise<unknown>>;
    expect(typeof app.armLateKill).toBe("function");
    await app.armLateKill();
    await runtime.openApp("fixture");
    const first = requireFixture(
      workerRegistry().get("fixture"),
      'app-worker-runtime.test.ts:99: expected workerRegistry().get("fixture")',
    );
    expect(first.alive).toBe(true);
    const window = runtime.appWindows("fixture")[0];
    // The user closes the window: the record is swept at once, the old
    // worker's onQuit keeps running (150 ms, then killApp by id).
    window.dispose();
    await sleep(0);
    runtime.maybeQuit("fixture");
    expect(runtime.appWindows("fixture")).toHaveLength(0);
    // The replacement launches while the old shutdown is still in flight.
    await runtime.openApp("fixture");
    const second = requireFixture(
      workerRegistry().get("fixture"),
      'app-worker-runtime.test.ts:110: expected workerRegistry().get("fixture")',
    );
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

test("a throwing or stale command run does not fault the app worker", async () => {
  const { runtime } = runtimeHarness();
  try {
    await runtime.openApp("fixture");
    const app = (await runtime.loadAppModule("fixture")) as Record<string, () => Promise<unknown>>;
    await app.installThrowingCommand();
    const win = runtime.appWindows("fixture")[0];
    for (let i = 0; i < 50 && !win.command("fixture.throw"); i++) await sleep(10);
    const command = requireFixture(
      win.command("fixture.throw"),
      'app-worker-runtime.test.ts:130: expected win.command("fixture.throw")',
    );
    expect(command).not.toBeNull();
    command.run();
    await sleep(50);
    expect(workerRegistry().get("fixture")?.alive).toBe(true);
    await app.removeThrowingCommand();
    command.run();
    await sleep(50);
    expect(workerRegistry().get("fixture")?.alive).toBe(true);
    expect(await app.frameState()).not.toBeNull();
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("an overlay a worker app closes lets go of what it took", async () => {
  const { runtime } = runtimeHarness();
  try {
    await runtime.openApp("fixture");
    const app = (await runtime.loadAppModule("fixture")) as Record<string, () => Promise<unknown>>;
    // All of it, though one of the cleanups fails, which is still reported.
    expect(await app.closeOverlay()).toEqual({
      released: 1,
      reported: "Error: fixture cleanup failed",
    });
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("HMR stages a new worker and swaps its shadow under the same frame", async () => {
  const { runtime } = runtimeHarness();
  try {
    await runtime.openApp("fixture");
    const oldWorker = requireFixture(
      workerRegistry().get("fixture"),
      'app-worker-runtime.test.ts:149: expected workerRegistry().get("fixture")',
    );
    const oldInstance = (await runtime.loadAppModule("fixture")) as Record<
      string,
      () => Promise<unknown>
    >;
    await oldInstance.armLateKill();
    const frame = runtime.appWindows("fixture")[0];
    windowSystem(frame).applyFrameState({ minimized: true });
    const result = await runtime.replaceAppModuleForDevelopment(
      "fixture",
      await import("./app-worker.fixture.ts"),
      FIXTURE_ENTRY,
    );
    expect(result).toBe(true);
    expect(runtime.appWindows("fixture")).toEqual([frame]);
    expect(windowSystem(frame).frameState().minimized).toBe(true);
    const nextWorker = requireFixture(
      workerRegistry().get("fixture"),
      'app-worker-runtime.test.ts:165: expected workerRegistry().get("fixture")',
    );
    expect(nextWorker).not.toBe(oldWorker);
    expect(nextWorker.alive).toBe(true);
    await sleep(600);
    expect(oldWorker.alive).toBe(false);
    expect(nextWorker.alive).toBe(true);
    expect(runtime.appWindows("fixture")).toEqual([frame]);
    const nextInstance = (await runtime.loadAppModule("fixture")) as Record<
      string,
      () => Promise<unknown>
    >;
    await nextInstance.openAnother();
    expect(runtime.appWindows("fixture")).toHaveLength(2);
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("handoff sends the frame state changed while the replacement is staged", async () => {
  const { runtime } = runtimeHarness();
  try {
    await runtime.openApp("fixture");
    const frame = runtime.appWindows("fixture")[0];
    const swap = runtime.replaceAppModuleForDevelopment(
      "fixture",
      await import("./app-worker-delayed.fixture.ts"),
      DELAYED_ENTRY,
    );
    await sleep(200);
    windowSystem(frame).applyFrameState({ minimized: true, active: false });
    expect(await swap).toBe(true);
    expect(runtime.appWindows("fixture")).toEqual([frame]);
    const instance = (await runtime.loadAppModule("fixture")) as Record<
      string,
      () => Promise<unknown>
    >;
    expect(await instance.frameState()).toEqual({
      minimized: true,
      active: false,
      suspended: true,
    });
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("a singleton with an old onClose callback takes the relaunch path", async () => {
  const { runtime } = runtimeHarness(ON_CLOSE_ENTRY);
  try {
    await runtime.openApp("fixture");
    const oldWorker = requireFixture(
      workerRegistry().get("fixture"),
      'app-worker-runtime.test.ts:215: expected workerRegistry().get("fixture")',
    );
    const frame = runtime.appWindows("fixture")[0];
    expect(oldWorker.handoffEligible).toBe(false);
    const replaced = await runtime.replaceAppModuleForDevelopment(
      "fixture",
      await import("./app-worker-onclose.fixture.ts"),
      ON_CLOSE_ENTRY,
    );
    expect(replaced).toBe(true);
    expect(oldWorker.alive).toBe(false);
    expect(runtime.appWindows("fixture")[0]).not.toBe(frame);
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("a failed staged import falls back to the singleton relaunch", async () => {
  const { runtime } = runtimeHarness();
  try {
    await runtime.openApp("fixture");
    const oldWorker = requireFixture(
      workerRegistry().get("fixture"),
      'app-worker-runtime.test.ts:235: expected workerRegistry().get("fixture")',
    );
    const frame = runtime.appWindows("fixture")[0];
    const replaced = await runtime.replaceAppModuleForDevelopment(
      "fixture",
      await import("./app-worker.fixture.ts"),
      new URL("./missing-hmr-entry.ts", import.meta.url).href,
    );
    expect(replaced).toBe(true);
    expect(oldWorker.alive).toBe(false);
    expect(workerRegistry().get("fixture")).not.toBe(oldWorker);
    expect(runtime.appWindows("fixture")).toHaveLength(1);
    expect(runtime.appWindows("fixture")[0]).not.toBe(frame);
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("a staged show timeout falls back to the singleton relaunch", async () => {
  const { runtime } = runtimeHarness();
  try {
    await runtime.openApp("fixture");
    const oldWorker = requireFixture(
      workerRegistry().get("fixture"),
      'app-worker-runtime.test.ts:256: expected workerRegistry().get("fixture")',
    );
    const frame = runtime.appWindows("fixture")[0];
    const replaced = await runtime.replaceAppModuleForDevelopment(
      "fixture",
      await import("./app-worker.fixture.ts"),
      new URL("./app-worker-hang.fixture.ts", import.meta.url).href,
    );
    expect(replaced).toBe(true);
    expect(oldWorker.alive).toBe(false);
    expect(workerRegistry().get("fixture")).not.toBe(oldWorker);
    expect(runtime.appWindows("fixture")).toHaveLength(1);
    expect(runtime.appWindows("fixture")[0]).not.toBe(frame);
  } finally {
    await runtime.dispose();
  }
}, 60_000);

test("a failure after retiring the old shadow still relaunches the singleton", async () => {
  const { runtime } = runtimeHarness();
  try {
    await runtime.openApp("fixture");
    const oldWorker = requireFixture(
      workerRegistry().get("fixture"),
      'app-worker-runtime.test.ts:277: expected workerRegistry().get("fixture")',
    );
    const frame = runtime.appWindows("fixture")[0];
    const originalRetire = oldWorker.retireForHandoff.bind(oldWorker);
    (oldWorker as { retireForHandoff: typeof originalRetire }).retireForHandoff = (win) => {
      originalRetire(win);
      throw new Error("injected post-retire failure");
    };
    expect(
      await runtime.replaceAppModuleForDevelopment(
        "fixture",
        await import("./app-worker.fixture.ts"),
        FIXTURE_ENTRY,
      ),
    ).toBe(true);
    expect(oldWorker.alive).toBe(false);
    expect(workerRegistry().get("fixture")).not.toBe(oldWorker);
    expect(runtime.appWindows("fixture")).toHaveLength(1);
    expect(runtime.appWindows("fixture")[0]).not.toBe(frame);
  } finally {
    await runtime.dispose();
  }
}, 60_000);
