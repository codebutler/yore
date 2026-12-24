import { itemAt } from "../../../std/array.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { Window } from "../../../gui/toolkit.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import {
  AppRuntimeDuplicateOwnershipError,
  AppRuntimeDisposedError,
  AppRuntimeStaleOperationError,
  createAppRuntime,
  type AppRuntime,
  type AppRuntimeDevelopmentHost,
  type AppRuntimeOptions,
} from "./app-runtime.ts";
import type {
  AppCatalogContext,
  AppFactoryContext,
  AppInstance,
  AppManifest,
  AppModule,
  AppProcessScope,
} from "./app-registry-types.ts";
import {
  createLaunchFailureReporter,
  launchFailureReported,
  type LaunchFailureNotice,
} from "./launch-failure.ts";
import { forgetStart, startFrom, startWindow } from "./start-window.ts";
import { CancelError } from "../../packages/cancel.ts";
import type { WindowClosedSettlement } from "../../windows/internal/window-close-events.ts";
import { noteWindowDeparture } from "../../windows/internal/window-departures.ts";
import type { AppVfs } from "../../files/internal/vfs-instance.ts";
import type { Program } from "../../program/internal/program.ts";
import { app as programApp, title as programTitle } from "../../program.ts";
import {
  createLazyWindowMountBridge,
  type ProcessOwnedWindowMounts,
  WindowMountOwnershipStaleError,
} from "../../windows/internal/window-mount-bridge.ts";

const unusedVfs = Object.freeze({}) as AppVfs;

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

class ManualScheduler {
  private now = 0;
  private nextId = 1;
  private tasks = new Map<number, { callback: () => void; due: number; interval: number | null }>();

  readonly scheduling: AppRuntimeOptions["scheduling"] = {
    setTimeout: (callback, milliseconds) => this.add(callback, milliseconds, null),
    clearTimeout: (timer) => this.tasks.delete(typeof timer === "number" ? timer : NaN),
    setInterval: (callback, milliseconds) => this.add(callback, milliseconds, milliseconds),
    clearInterval: (timer) => this.tasks.delete(typeof timer === "number" ? timer : NaN),
    scheduleFrame: (callback) => {
      const timer = this.add(
        () => {
          callback(this.now);
        },
        16,
        null,
      );
      return () => this.tasks.delete(typeof timer === "number" ? timer : NaN);
    },
  };

  get size() {
    return this.tasks.size;
  }

  advance(milliseconds: number) {
    const target = this.now + milliseconds;
    for (;;) {
      const next = itemAt(
        [...this.tasks.entries()]
          .filter(([, task]) => task.due <= target)
          .sort((a, b) => a[1].due - b[1].due || a[0] - b[0]),
        0,
      );
      if (!next) break;
      const [id, task] = next;
      this.now = task.due;
      if (task.interval === null) this.tasks.delete(id);
      else task.due += task.interval;
      task.callback();
    }
    this.now = target;
  }

  private add(callback: () => void, milliseconds: number, interval: number | null): number {
    const id = this.nextId++;
    this.tasks.set(id, { callback, due: this.now + milliseconds, interval });
    return id;
  }
}

function manifest(module: () => Promise<AppModule>, kind = "app"): AppManifest {
  return { label: "Probe", kind, module };
}

function emptyDevelopmentHost(): AppRuntimeDevelopmentHost {
  return {
    isInstanceWindow: () => false,
    currentPath: () => null,
    stat: () => fixturePromise(() => null),
    activeWindow: () => null,
    minimizeWindow: () => {},
    showWindowGroup: () => {},
    releaseInstanceWindow: () => {},
    instanceWindowRebuilt: async () => {},
  };
}

function factoryContext(
  scope: AppProcessScope,
  catalog: AppCatalogContext,
  program: Program,
): AppFactoryContext {
  const windows: AppFactoryContext["windows"] = Object.freeze({
    mount: () => {
      return fixturePromise(() => {
        throw new Error("No window host in the runtime unit harness");
      });
    },
    windows: () => scope.windows(),
    frontmost: () => null,
    show: () => {},
    hide: () => {},
    close: () => fixturePromise(() => true),
    onBeforeClose: () => () => {},
  });
  return Object.freeze({
    appId: scope.appId,
    program,
    windows,
    vfs: unusedVfs,
    catalog,
    lifecycle: { onSuspend: () => () => {} },
    content: Object.freeze({
      readText: () => {
        return fixturePromise(() => {
          throw new Error("No content assets in the runtime unit harness");
        });
      },
    }),
    urls: Object.freeze({
      openHttp: () =>
        fixturePromise(() =>
          Object.freeze({
            disposition: "unavailable" as const,
            reason: "web-content-unavailable" as const,
          }),
        ),
    }),
  });
}

function harness(
  catalog: Readonly<Record<string, AppManifest>>,
  options: {
    scheduler?: ManualScheduler;
    development?: AppRuntimeDevelopmentHost | (() => Promise<AppRuntimeDevelopmentHost>);
    processChanged?: () => void;
    close?: (window: Window) => Promise<boolean>;
    launchFailed?: AppRuntimeOptions["events"]["launchFailed"];
    playSaver?: (id: string) => void;
    createFactoryContext?: (
      scope: AppProcessScope,
      catalog: AppCatalogContext,
      program: Program,
    ) => AppFactoryContext;
  } = {},
) {
  const scheduler = options.scheduler ?? new ManualScheduler();
  const closed = new Set<(settlement: WindowClosedSettlement) => void>();
  let processNotifications = 0;
  let serviceNotifications = 0;
  const development = options.development ?? emptyDevelopmentHost();
  const runtime = createAppRuntime({
    catalog,
    events: {
      processesChanged: () => {
        processNotifications++;
        options.processChanged?.();
      },
      servicesChanged: () => {
        serviceNotifications++;
      },
      onWindowClosed: (callback) => {
        closed.add(callback);
        return () => closed.delete(callback);
      },
      ...(options.launchFailed ? { launchFailed: options.launchFailed } : {}),
      ...(options.playSaver ? { playSaver: options.playSaver } : {}),
    },
    scheduling: scheduler.scheduling,
    windows: {
      showHideMilliseconds: 500,
      close: options.close ?? (() => fixturePromise(() => true)),
    },
    createFactoryContext: options.createFactoryContext ?? factoryContext,
    loadDevelopmentHost:
      typeof development === "function" ? development : () => fixturePromise(() => development),
  });
  return {
    runtime,
    scheduler,
    emitClosed(window: Window, disposition: WindowClosedSettlement["disposition"] = "detached") {
      for (const callback of closed) callback({ window, disposition });
    },
    listenerCount: () => closed.size,
    processNotifications: () => processNotifications,
    serviceNotifications: () => serviceNotifications,
  };
}

async function captureUnhandled(run: () => Promise<void>) {
  const reasons: unknown[] = [];
  const listener = (reason: unknown) => reasons.push(reason);
  process.on("unhandledRejection", listener);
  try {
    await run();
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  } finally {
    process.off("unhandledRejection", listener);
  }
  expect(reasons).toEqual([]);
}

describe("application runtime ownership", () => {
  test("a tracked service keeps a windowless process until its receipt is released", async () => {
    const { runtime } = harness({
      probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))),
    });
    try {
      const first = await runtime.loadAppModule("probe");
      const release = runtime.getProc("probe").keepAlive();
      runtime.maybeQuit("probe");
      expect(await runtime.loadAppModule("probe")).toBe(first);
      release();
      await Promise.resolve();
      expect(await runtime.loadAppModule("probe")).not.toBe(first);
    } finally {
      await runtime.dispose();
    }
  });

  test("importing the core installs no timers, listeners, or ambient runtime", () => {
    const probe = String.raw`
      const originalTimeout = globalThis.setTimeout;
      let timers = 0;
      let listeners = 0;
      globalThis.setTimeout = (...args) => { timers++; return originalTimeout(...args); };
      globalThis.addEventListener = () => { listeners++; };
      await import("./sdk/system/apps/internal/app-runtime.ts");
      console.log(JSON.stringify({ timers, listeners }));
      process.exit(timers === 0 && listeners === 0 ? 0 : 1);
    `;
    const result = spawnSync(process.execPath, ["-e", probe], {
      cwd: import.meta.dir + "/../../../..",
      encoding: "utf8",
      timeout: 5_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('{"timers":0,"listeners":0}');
  });

  test("two runtimes isolate catalog overlays, services, resources, and disposal", async () => {
    let creates = 0;
    let scopeA!: AppProcessScope;
    let scopeB!: AppProcessScope;
    const catalog = {
      probe: manifest(() =>
        fixturePromise(() => ({ create: () => ({ generation: ++creates }) as AppInstance })),
      ),
    };
    const a = harness(catalog, {
      createFactoryContext: (scope, catalogContext, program) => {
        scopeA = scope;
        return factoryContext(scope, catalogContext, program);
      },
    });
    const b = harness(catalog, {
      createFactoryContext: (scope, catalogContext, program) => {
        scopeB = scope;
        return factoryContext(scope, catalogContext, program);
      },
    });
    let teardownA = 0;
    let teardownB = 0;
    let serviceQuitA = 0;
    a.runtime.registerDynamicApp("droplet", {
      label: "Droplet",
      kind: "app",
      category: "app",
      icon: "",
      fileIcon: "",
      description: "",
      module: () =>
        fixturePromise(() => ({
          create: () => ({
            show: async () => {},
            hide: () => {},
            isVisible: () => false,
            openFile: async () => {},
            onQuit: () => {},
          }),
        })),
    });
    expect(a.runtime.APPS.droplet).toBeDefined();
    expect(b.runtime.APPS.droplet).toBeUndefined();
    a.runtime.getProc("probe").registerTeardown(() => teardownA++);
    b.runtime.getProc("probe").registerTeardown(() => teardownB++);
    expect(scopeA).not.toBe(scopeB);
    expect(scopeA.current()).toBe(true);
    expect(scopeB.current()).toBe(true);
    a.runtime.registerService("only-a", {
      isActive: () => true,
      quit: () => {
        return fixturePromise(() => {
          serviceQuitA++;
        });
      },
    });
    const instanceB = await b.runtime.loadAppModule("probe");
    await a.runtime.dispose();
    expect(teardownA).toBe(1);
    expect(teardownB).toBe(0);
    expect(serviceQuitA).toBe(1);
    expect(scopeA.current()).toBe(false);
    expect(scopeB.current()).toBe(true);
    expect(a.listenerCount()).toBe(0);
    expect(b.listenerCount()).toBe(1);
    expect(await b.runtime.loadAppModule("probe")).toBe(instanceB);
    await b.runtime.dispose();
    expect(teardownB).toBe(1);
  });

  test("a quitting app lets a window that is already leaving finish, then disposes it", async () => {
    const scopes: AppProcessScope[] = [];
    const owned = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      {
        createFactoryContext: (scope, catalogContext, program) => {
          scopes.push(scope);
          return factoryContext(scope, catalogContext, program);
        },
      },
    );
    await owned.runtime.loadAppModule("probe");
    const leaving = windowFixture("probe", false);
    scopes[0].ownWindow(leaving.semantic);
    // A dialog's sheet sliding away as the program that showed it ends.
    const gone = deferred<undefined>();
    noteWindowDeparture(leaving.semantic, gone.promise);
    await owned.runtime.retireApp("probe");
    expect(owned.runtime.listRunningProcesses().some((p) => p.id === "probe")).toBe(false);
    expect(leaving.semantic.lifecycle).toBe("mounted");
    gone.resolve(undefined);
    await gone.promise;
    await Promise.resolve();
    await Promise.resolve();
    expect(leaving.semantic.lifecycle).toBe("disposed");
    await owned.runtime.dispose();
    leaving.environment.dispose();
  });

  test("retireApp waits for onQuit before releasing the app's windows", async () => {
    const scopes: AppProcessScope[] = [];
    const saved = deferred<undefined>();
    const seen: string[] = [];
    const owned = harness(
      {
        probe: manifest(() =>
          fixturePromise(() => ({
            create: () => ({
              onQuit: async () => {
                seen.push(`onQuit: window ${String(scopes.at(-1)?.windows()[0]?.lifecycle)}`);
                await saved.promise;
                seen.push(`saved: window ${String(scopes.at(-1)?.windows()[0]?.lifecycle)}`);
              },
            }),
          })),
        ),
      },
      {
        createFactoryContext: (scope, catalogContext, program) => {
          scopes.push(scope);
          return factoryContext(scope, catalogContext, program);
        },
      },
    );
    await owned.runtime.loadAppModule("probe");
    const page = windowFixture("probe", true);
    scopes[0].ownWindow(page.semantic);
    const retired = owned.runtime.retireApp("probe");
    await Promise.resolve();
    expect(page.semantic.lifecycle).toBe("mounted");
    saved.resolve(undefined);
    await retired;
    expect(seen).toEqual(["onQuit: window mounted", "saved: window mounted"]);
    expect(page.semantic.lifecycle).toBe("disposed");
    expect(owned.runtime.listRunningProcesses().some((p) => p.id === "probe")).toBe(false);
    await owned.runtime.dispose();
    page.environment.dispose();
  });

  test("factory contexts and process scopes are exact to one runtime record", async () => {
    const scopes: AppProcessScope[] = [];
    const contexts: AppFactoryContext[] = [];
    const owned = harness(
      {
        probe: manifest(() =>
          fixturePromise(() => ({
            create: (context) => {
              contexts.push(context);
              return {};
            },
          })),
        ),
      },
      {
        createFactoryContext: (scope, catalogContext, program) => {
          scopes.push(scope);
          return factoryContext(scope, catalogContext, program);
        },
      },
    );

    const first = await owned.runtime.loadAppModule("probe");
    expect(await owned.runtime.loadAppModule("probe")).toBe(first);
    expect(contexts.map((context) => context.appId)).toEqual(["probe"]);
    expect(scopes).toHaveLength(1);
    const firstWindow = windowFixture("probe", false);
    scopes[0].ownWindow(firstWindow.semantic);
    expect(scopes[0].windows()).toEqual([firstWindow.semantic]);

    owned.runtime.killApp("probe");
    expect(scopes[0].current()).toBe(false);
    expect(firstWindow.semantic.lifecycle).toBe("disposed");

    const second = await owned.runtime.loadAppModule("probe");
    expect(second).not.toBe(first);
    expect(scopes).toHaveLength(2);
    expect(contexts.map((context) => context.appId)).toEqual(["probe", "probe"]);
    const secondWindow = windowFixture("probe", false);
    expect(() => scopes[0].ownWindow(secondWindow.semantic)).toThrow(AppRuntimeStaleOperationError);
    scopes[1].ownWindow(secondWindow.semantic);
    expect(scopes[1].windows()).toEqual([secondWindow.semantic]);

    await owned.runtime.dispose();
    firstWindow.environment.dispose();
    secondWindow.environment.dispose();
  });

  test("mount composition captures only known apps and never reuses a replaced record scope", async () => {
    const owned = harness({
      probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))),
    });
    expect(owned.runtime.captureProcessScope("service-only")).toBeNull();

    const first = owned.runtime.captureProcessScope("probe");
    expect(first?.current()).toBe(true);
    owned.runtime.killApp("probe");
    expect(first?.current()).toBe(false);

    const second = owned.runtime.captureProcessScope("probe");
    expect(second).not.toBe(first);
    expect(second?.current()).toBe(true);
    await owned.runtime.dispose();
    expect(second?.current()).toBe(false);
  });

  test("the lazy browser mount bridge cannot attribute an old instance mount to its replacement", async () => {
    const owned = harness({
      probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))),
    });
    const loader = deferred<ProcessOwnedWindowMounts>();
    const delegated: Array<AppProcessScope | null> = [];
    const mounted = new Window({ frame: { name: "Mounted" } });
    const mount = createLazyWindowMountBridge(
      owned.runtime.captureProcessScope,
      () => loader.promise,
    );

    const staleMount = mount({ app: "probe", title: "Probe" });
    const firstScope = owned.runtime.captureProcessScope("probe");
    owned.runtime.killApp("probe");
    const replacementScope = owned.runtime.captureProcessScope("probe");
    loader.resolve({
      mountWindowOwned: (_manifest, scope) => {
        return fixturePromise(() => {
          delegated.push(scope);
          return mounted;
        });
      },
    });

    {
      expect(staleMount).rejects.toBeInstanceOf(WindowMountOwnershipStaleError);
      await Promise.resolve();
    }
    expect(firstScope?.current()).toBe(false);
    expect(delegated).toEqual([]);
    expect(await mount({ app: "probe", title: "Probe" })).toBe(mounted);
    expect(delegated).toEqual([replacementScope]);
    await owned.runtime.dispose();
  });

  test("window ownership rejects when its notification replaces the exact record", async () => {
    const scopes: AppProcessScope[] = [];
    let owned!: ReturnType<typeof harness>;
    let replaceOnNotification = false;
    let replacement!: Promise<AppInstance>;
    owned = harness(
      {
        probe: manifest(() =>
          fixturePromise(() => ({
            create: () => ({}),
          })),
        ),
      },
      {
        createFactoryContext: (scope, catalogContext, program) => {
          scopes.push(scope);
          return factoryContext(scope, catalogContext, program);
        },
        processChanged: () => {
          if (!replaceOnNotification) return;
          replaceOnNotification = false;
          owned.runtime.killApp("probe");
          replacement = owned.runtime.loadAppModule("probe");
        },
      },
    );
    const first = await owned.runtime.loadAppModule("probe");
    const firstWindow = windowFixture("probe", false);

    replaceOnNotification = true;
    expect(() => scopes[0].ownWindow(firstWindow.semantic)).toThrow(AppRuntimeStaleOperationError);
    const second = await replacement;
    expect(second).not.toBe(first);
    expect(scopes).toHaveLength(2);
    expect(scopes[0].current()).toBe(false);
    expect(scopes[1].current()).toBe(true);
    expect(scopes[1].windows()).toEqual([]);
    expect(firstWindow.semantic.lifecycle).toBe("disposed");

    const secondWindow = windowFixture("probe", false);
    const release = scopes[1].ownWindow(secondWindow.semantic);
    expect(scopes[1].windows()).toEqual([secondWindow.semantic]);
    release();
    await owned.runtime.dispose();
    firstWindow.environment.dispose();
    secondWindow.environment.dispose();
  });

  test("a throwing ownership notification rolls back only that acquisition", async () => {
    const failure = new Error("process observer failed");
    let throwOnNotification = false;
    let scope!: AppProcessScope;
    const owned = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      {
        createFactoryContext: (value, catalogContext, program) => {
          scope = value;
          return factoryContext(value, catalogContext, program);
        },
        processChanged: () => {
          if (throwOnNotification) throw failure;
        },
      },
    );
    const instance = await owned.runtime.loadAppModule("probe");
    const fixture = windowFixture("probe", false);

    throwOnNotification = true;
    expect(() => scope.ownWindow(fixture.semantic)).toThrow(failure);
    throwOnNotification = false;
    expect(scope.current()).toBe(true);
    expect(scope.windows()).toEqual([]);
    expect(fixture.semantic.lifecycle).toBe("mounted");
    expect(await owned.runtime.loadAppModule("probe")).toBe(instance);

    const release = scope.ownWindow(fixture.semantic);
    expect(scope.windows()).toEqual([fixture.semantic]);
    release();
    await owned.runtime.dispose();
    fixture.semantic.dispose();
    fixture.environment.dispose();
  });

  test("a throwing notification cannot roll back its same-window reacquisition", async () => {
    const failure = new Error("observer replaced ownership");
    let owned!: ReturnType<typeof harness>;
    let scope!: AppProcessScope;
    let fixture!: ReturnType<typeof windowFixture>;
    let replaceOnNotification = false;
    let replacementRelease!: () => void;
    owned = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      {
        createFactoryContext: (value, catalogContext, program) => {
          scope = value;
          return factoryContext(value, catalogContext, program);
        },
        processChanged: () => {
          if (!replaceOnNotification) return;
          replaceOnNotification = false;
          owned.runtime.unregisterWindow("probe", fixture.semantic);
          replacementRelease = scope.ownWindow(fixture.semantic);
          throw failure;
        },
      },
    );
    const instance = await owned.runtime.loadAppModule("probe");
    fixture = windowFixture("probe", false);

    replaceOnNotification = true;
    expect(() => scope.ownWindow(fixture.semantic)).toThrow(failure);
    expect(scope.windows()).toEqual([fixture.semantic]);
    expect(scope.ownsWindow(fixture.semantic)).toBe(true);
    expect(fixture.semantic.lifecycle).toBe("mounted");
    expect(await owned.runtime.loadAppModule("probe")).toBe(instance);

    replacementRelease();
    expect(scope.windows()).toEqual([]);
    await owned.runtime.dispose();
    fixture.semantic.dispose();
    fixture.environment.dispose();
  });

  test("an old receipt cannot release a legacy unregister-register replacement", async () => {
    let scope!: AppProcessScope;
    const owned = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      {
        createFactoryContext: (value, catalogContext, program) => {
          scope = value;
          return factoryContext(value, catalogContext, program);
        },
      },
    );
    await owned.runtime.loadAppModule("probe");
    const fixture = windowFixture("probe", false);

    const staleRelease = scope.ownWindow(fixture.semantic);
    owned.runtime.unregisterWindow("probe", fixture.semantic);
    owned.runtime.registerWindow("probe", fixture.semantic);
    staleRelease();
    expect(scope.windows()).toEqual([fixture.semantic]);
    expect(scope.ownsWindow(fixture.semantic)).toBe(true);

    owned.runtime.unregisterWindow("probe", fixture.semantic);
    expect(scope.windows()).toEqual([]);
    await owned.runtime.dispose();
    fixture.semantic.dispose();
    fixture.environment.dispose();
  });

  test("scope ownership rejects duplicate identities and old receipts cannot release reacquisitions", async () => {
    let scope!: AppProcessScope;
    let teardowns = 0;
    const owned = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      {
        createFactoryContext: (value, catalogContext, program) => {
          scope = value;
          return factoryContext(value, catalogContext, program);
        },
      },
    );
    await owned.runtime.loadAppModule("probe");
    const fixture = windowFixture("probe", false);

    const firstWindowRelease = scope.ownWindow(fixture.semantic);
    expect(scope.ownsWindow(fixture.semantic)).toBe(true);
    expect(() => scope.ownWindow(fixture.semantic)).toThrow(AppRuntimeDuplicateOwnershipError);
    firstWindowRelease();
    expect(scope.ownsWindow(fixture.semantic)).toBe(false);
    const secondWindowRelease = scope.ownWindow(fixture.semantic);
    firstWindowRelease();
    expect(scope.windows()).toEqual([fixture.semantic]);
    expect(scope.ownsWindow(fixture.semantic)).toBe(true);

    const teardown = () => teardowns++;
    const firstTeardownRelease = scope.own(teardown);
    expect(() => scope.own(teardown)).toThrow(AppRuntimeDuplicateOwnershipError);
    firstTeardownRelease();
    const secondTeardownRelease = scope.own(teardown);
    firstTeardownRelease();

    secondWindowRelease();
    expect(scope.ownsWindow(fixture.semantic)).toBe(false);
    await owned.runtime.dispose();
    expect(teardowns).toBe(1);
    secondTeardownRelease();
    fixture.semantic.dispose();
    fixture.environment.dispose();
  });

  test("window ownership is mounted-record identity independent of retained visibility", async () => {
    let scope!: AppProcessScope;
    const owned = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      {
        createFactoryContext: (value, catalogContext, program) => {
          scope = value;
          return factoryContext(value, catalogContext, program);
        },
      },
    );
    await owned.runtime.loadAppModule("probe");
    const fixture = windowFixture("probe", false);

    const firstRelease = scope.ownWindow(fixture.semantic);
    windowSystem(fixture.semantic).applyFrameState({ closed: true, visible: false });
    expect(scope.windows()).toEqual([]);
    expect(scope.ownsWindow(fixture.semantic)).toBe(true);

    firstRelease();
    expect(scope.ownsWindow(fixture.semantic)).toBe(false);
    const secondRelease = scope.ownWindow(fixture.semantic);
    expect(scope.ownsWindow(fixture.semantic)).toBe(true);
    fixture.semantic.dispose();
    expect(scope.ownsWindow(fixture.semantic)).toBe(false);
    secondRelease();

    await owned.runtime.dispose();
    fixture.environment.dispose();
  });

  test("same-id process recreation cannot alias old window ownership", async () => {
    const scopes: AppProcessScope[] = [];
    const owned = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      {
        createFactoryContext: (scope, catalogContext, program) => {
          scopes.push(scope);
          return factoryContext(scope, catalogContext, program);
        },
      },
    );
    await owned.runtime.loadAppModule("probe");
    const first = windowFixture("probe", false);
    scopes[0].ownWindow(first.semantic);
    expect(scopes[0].ownsWindow(first.semantic)).toBe(true);

    owned.runtime.killApp("probe");
    await owned.runtime.loadAppModule("probe");
    const replacement = windowFixture("probe", false);
    scopes[1].ownWindow(replacement.semantic);

    expect(scopes[0].current()).toBe(false);
    expect(scopes[0].ownsWindow(first.semantic)).toBe(false);
    expect(scopes[0].ownsWindow(replacement.semantic)).toBe(false);
    expect(scopes[1].ownsWindow(first.semantic)).toBe(false);
    expect(scopes[1].ownsWindow(replacement.semantic)).toBe(true);

    await owned.runtime.dispose();
    first.environment.dispose();
    replacement.environment.dispose();
  });

  test("factory-context construction failure sweeps owned resources and permits retry", async () => {
    let attempts = 0;
    let cleanups = 0;
    const scopes: AppProcessScope[] = [];
    const owned = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      {
        createFactoryContext: (scope, catalogContext, program) => {
          scopes.push(scope);
          scope.own(() => cleanups++);
          if (++attempts === 1) throw new Error("context failed");
          return factoryContext(scope, catalogContext, program);
        },
      },
    );

    {
      expect(owned.runtime.loadAppModule("probe")).rejects.toThrow("context failed");
      await Promise.resolve();
    }
    expect({ attempts, cleanups, running: owned.runtime.listRunningProcesses() }).toEqual({
      attempts: 1,
      cleanups: 1,
      running: [],
    });
    expect(scopes[0].current()).toBe(false);

    {
      expect(owned.runtime.loadAppModule("probe")).resolves.toBeDefined();
      await Promise.resolve();
    }
    expect(attempts).toBe(2);
    expect(scopes[1].current()).toBe(true);
    await owned.runtime.dispose();
    expect(cleanups).toBe(2);
  });

  test("reentrant cancellation retires a constructing context without publishing it", async () => {
    let runtime!: AppRuntime;
    let attempts = 0;
    let cleanups = 0;
    let notificationsBefore = 0;
    const scopes: AppProcessScope[] = [];
    const owned = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      {
        processChanged: () => notificationsBefore++,
        createFactoryContext: (scope, catalogContext, program) => {
          scopes.push(scope);
          // Reentrant legacy resource acquisition resolves the exact record
          // currently constructing its context rather than starting a second
          // context or attaching to a later same-id record.
          runtime.getProc(scope.appId).registerTeardown(() => cleanups++);
          if (++attempts === 1) runtime.killApp("probe");
          return factoryContext(scope, catalogContext, program);
        },
      },
    );
    runtime = owned.runtime;

    {
      expect(runtime.loadAppModule("probe")).rejects.toBeInstanceOf(AppRuntimeStaleOperationError);
      await Promise.resolve();
    }
    expect({ attempts, cleanups, notificationsBefore }).toEqual({
      attempts: 1,
      cleanups: 1,
      notificationsBefore: 0,
    });
    expect(scopes[0].current()).toBe(false);

    {
      expect(runtime.loadAppModule("probe")).resolves.toBeDefined();
      await Promise.resolve();
    }
    expect(scopes[1].current()).toBe(true);
    await runtime.dispose();
    expect(cleanups).toBe(2);
  });

  test("disposing during context construction retires its exact scope", async () => {
    let runtime!: AppRuntime;
    let cleanup = 0;
    let scope!: AppProcessScope;
    const owned = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      {
        createFactoryContext: (value, catalogContext, program) => {
          scope = value;
          scope.own(() => cleanup++);
          void runtime.dispose();
          return factoryContext(scope, catalogContext, program);
        },
      },
    );
    runtime = owned.runtime;

    await captureUnhandled(async () => {
      {
        expect(runtime.loadAppModule("probe")).rejects.toBeInstanceOf(AppRuntimeDisposedError);
        await Promise.resolve();
      }
      await runtime.dispose();
    });
    expect(scope.current()).toBe(false);
    expect(cleanup).toBe(1);
  });

  test("dispose promptly cancels an unresolved load and ignores either late settlement", async () => {
    for (const settle of ["resolve", "reject"] as const) {
      const module = deferred<AppModule>();
      let creates = 0;
      const { runtime } = harness({ probe: manifest(() => module.promise) });
      await captureUnhandled(async () => {
        const load = runtime.loadAppModule("probe");
        const disposed = runtime.dispose();
        {
          expect(load).rejects.toBeInstanceOf(AppRuntimeDisposedError);
          await Promise.resolve();
        }
        await disposed;
        if (settle === "resolve") module.resolve({ create: () => (creates++, {}) });
        else module.reject(new Error("late loader failure"));
      });
      expect(creates).toBe(0);
    }
  });

  test("a factory that disposes synchronously cleans its unpublished instance once", async () => {
    let runtime!: AppRuntime;
    let quits = 0;
    ({ runtime } = harness({
      probe: manifest(() =>
        fixturePromise(() => ({
          create: () => {
            void runtime.dispose();
            return {
              onQuit: () => {
                quits++;
              },
            };
          },
        })),
      ),
    }));
    await captureUnhandled(async () => {
      {
        expect(runtime.loadAppModule("probe")).rejects.toBeInstanceOf(AppRuntimeDisposedError);
        await Promise.resolve();
      }
      await runtime.dispose();
    });
    expect(quits).toBe(1);
  });

  test("a notification cannot publish an instance after killing its record", async () => {
    let runtime!: AppRuntime;
    let quits = 0;
    let killOnNotification = true;
    ({ runtime } = harness(
      {
        probe: manifest(() =>
          fixturePromise(() => ({
            create: () => ({
              onQuit: () => {
                quits++;
              },
            }),
          })),
        ),
      },
      {
        processChanged: () => {
          if (!killOnNotification) return;
          killOnNotification = false;
          runtime.killApp("probe");
        },
      },
    ));
    {
      expect(runtime.loadAppModule("probe")).rejects.toBeInstanceOf(AppRuntimeStaleOperationError);
      await Promise.resolve();
    }
    expect(quits).toBe(1);
    await runtime.dispose();
  });

  test("dispose sweeps every owned scheduler resource, teardown, service, and subscription", async () => {
    const scheduler = new ManualScheduler();
    const owned = harness({}, { scheduler });
    let teardown = 0;
    let serviceQuit = 0;
    const proc = owned.runtime.getProc("probe");
    proc.setTimeout(() => {}, 10);
    proc.setInterval(() => {}, 10);
    proc.scheduleFrame(() => {});
    proc.registerTeardown(() => teardown++);
    owned.runtime.registerService("probe-service", {
      isActive: () => true,
      quit: () => {
        return fixturePromise(() => {
          serviceQuit++;
        });
      },
    });
    expect(scheduler.size).toBe(3);
    await owned.runtime.dispose();
    expect({
      scheduler: scheduler.size,
      teardown,
      serviceQuit,
      listeners: owned.listenerCount(),
    }).toEqual({ scheduler: 0, teardown: 1, serviceQuit: 1, listeners: 0 });
  });

  test("dispose independently attempts lifecycle and every owned cleanup while preserving falsey failures", async () => {
    const scheduler = new ManualScheduler();
    let stopped = 0;
    let windowAttempts = 0;
    let trayAttempts = 0;
    let intervalAttempts = 0;
    let timeoutAttempts = 0;
    let frameAttempts = 0;
    let teardownAttempts = 0;
    let serviceAttempts = 0;
    const frameFailure = new Error("frame cleanup failed");
    const teardownFailure = Symbol("teardown cleanup failed");
    Object.assign(scheduler.scheduling, {
      clearInterval: () => {
        intervalAttempts++;
        // Retain the original failure value in this propagation/cleanup regression.
        // oxlint-disable-next-line typescript/only-throw-error
        throw "";
      },
      clearTimeout: () => {
        timeoutAttempts++;
        // Retain the original failure value in this propagation/cleanup regression.
        // oxlint-disable-next-line typescript/only-throw-error
        throw Number.NaN;
      },
      scheduleFrame: () => () => {
        frameAttempts++;
        throw frameFailure;
      },
    });
    const owned = harness(
      {
        probe: manifest(
          () =>
            fixturePromise(() => ({
              create: () => ({
                // Retain the original failure value in this propagation/cleanup regression.
                // oxlint-disable-next-line typescript/prefer-promise-reject-errors
                onQuit: () => Promise.reject(undefined),
                stop: () => {
                  stopped++;
                  // Retain the original failure value in this propagation/cleanup regression.
                  // oxlint-disable-next-line typescript/only-throw-error
                  throw null;
                },
              }),
            })),
          "wallpaper",
        ),
      },
      { scheduler },
    );
    await owned.runtime.loadAppModule("probe");
    owned.runtime.registerWindow(
      "probe",
      new (class extends Window {
        override dispose() {
          windowAttempts++;
          // Retain the original failure value in this propagation/cleanup regression.
          // oxlint-disable-next-line typescript/only-throw-error
          throw 0;
        }
      })(),
    );
    owned.runtime.registerTrayIcon("probe", {}, () => {
      trayAttempts++;
      // Retain the original failure value in this propagation/cleanup regression.
      // oxlint-disable-next-line typescript/only-throw-error
      throw false;
    });
    const proc = owned.runtime.getProc("probe");
    proc.setInterval(() => {}, 10);
    proc.setTimeout(() => {}, 10);
    proc.scheduleFrame(() => {});
    proc.registerTeardown(() => {
      teardownAttempts++;
      // Retain the original failure value in this propagation/cleanup regression.
      // oxlint-disable-next-line typescript/only-throw-error
      throw teardownFailure;
    });
    owned.runtime.registerService("failing-service", {
      isActive: () => true,
      quit: () => {
        serviceAttempts++;
        // Retain the original failure value in this propagation/cleanup regression.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        return Promise.reject(false);
      },
    });

    let failure: unknown;
    try {
      await owned.runtime.dispose();
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([
      undefined,
      null,
      0,
      false,
      "",
      Number.NaN,
      frameFailure,
      teardownFailure,
      false,
    ]);
    expect({
      stopped,
      windowAttempts,
      trayAttempts,
      intervalAttempts,
      timeoutAttempts,
      frameAttempts,
      teardownAttempts,
      serviceAttempts,
      processes: owned.runtime.listRunningProcesses(),
    }).toEqual({
      stopped: 1,
      windowAttempts: 1,
      trayAttempts: 1,
      intervalAttempts: 1,
      timeoutAttempts: 1,
      frameAttempts: 1,
      teardownAttempts: 1,
      serviceAttempts: 1,
      processes: [],
    });
  });
});

describe("launch transactions", () => {
  test("failed initial show and start roll back only their exact unpublished generation", async () => {
    const launchers = [
      { kind: "app", launch: (runtime: AppRuntime) => runtime.openApp("probe") },
      { kind: "app", launch: (runtime: AppRuntime) => runtime.toggleAppVisibility("probe") },
      { kind: "wallpaper", launch: (runtime: AppRuntime) => runtime.openApp("probe") },
      { kind: "wallpaper", launch: (runtime: AppRuntime) => runtime.toggleAppVisibility("probe") },
      { kind: "wallpaper", launch: (runtime: AppRuntime) => runtime.startApp("probe") },
    ];
    for (const { kind, launch } of launchers) {
      let runtime!: AppRuntime;
      let cleanups = 0;
      let quits = 0;
      let creates = 0;
      const method = kind === "app" ? "show" : "start";
      ({ runtime } = harness({
        probe: manifest(
          () =>
            fixturePromise(() => ({
              create: () => {
                creates++;
                return {
                  [method]: () => {
                    runtime.getProc("probe").registerTeardown(() => cleanups++);
                    throw new Error("mount failed");
                  },
                  onQuit: () => {
                    quits++;
                  },
                };
              },
            })),
          kind,
        ),
      }));
      {
        expect(launch(runtime)).rejects.toThrow("mount failed");
        await Promise.resolve();
      }
      expect({ cleanups, quits, processes: runtime.listRunningProcesses() }).toEqual({
        cleanups: 1,
        quits: 1,
        processes: [],
      });
      {
        expect(runtime.loadAppModule("probe")).resolves.toBeDefined();
        await Promise.resolve();
      }
      expect(creates).toBe(2);
      await runtime.dispose();
    }
  });

  test("a later show failure leaves an established instance and its resources owned", async () => {
    let runtime!: AppRuntime;
    let calls = 0;
    let cleanups = 0;
    let quits = 0;
    const instance: AppInstance = {
      show: () => {
        calls++;
        if (calls === 1) runtime.getProc("probe").registerTeardown(() => cleanups++);
        else throw new Error("later failure");
      },
      onQuit: () => {
        quits++;
      },
    };
    ({ runtime } = harness({
      probe: manifest(() => fixturePromise(() => ({ create: () => instance }))),
    }));
    await runtime.openApp("probe");
    {
      expect(runtime.openApp("probe")).rejects.toThrow("later failure");
      await Promise.resolve();
    }
    expect(await runtime.loadAppModule("probe")).toBe(instance);
    expect({ cleanups, quits }).toEqual({ cleanups: 0, quits: 0 });
    await runtime.dispose();
    expect({ cleanups, quits }).toEqual({ cleanups: 1, quits: 1 });
  });

  test("a concurrent successful launch commits the generation before its owner fails", async () => {
    const firstShow = deferred<undefined>();
    let showCalls = 0;
    let quits = 0;
    const instance: AppInstance = {
      show: () => {
        showCalls++;
        if (showCalls === 1) return firstShow.promise;
      },
      onQuit: () => {
        quits++;
      },
    };
    const { runtime } = harness({
      probe: manifest(() => fixturePromise(() => ({ create: () => instance }))),
    });
    const first = runtime.openApp("probe");
    await Promise.resolve();
    await runtime.openApp("probe");
    firstShow.reject(new Error("first failed"));
    {
      expect(first).rejects.toThrow("first failed");
      await Promise.resolve();
    }
    expect(await runtime.loadAppModule("probe")).toBe(instance);
    expect(quits).toBe(0);
    await runtime.dispose();
    expect(quits).toBe(1);
  });

  test("quit preserves close-policy failure identity and leaves the application available", async () => {
    for (const failure of [undefined, new Error("close cleanup failed")]) {
      let quits = 0;
      const owned = harness(
        {
          probe: manifest(() =>
            fixturePromise(() => ({
              create: () => ({
                onQuit: () => {
                  quits++;
                },
              }),
            })),
          ),
        },
        {
          close: () => {
            return fixturePromise(() => {
              // Retain the original failure value in this propagation/cleanup regression.
              // oxlint-disable-next-line typescript/only-throw-error
              throw failure;
            });
          },
        },
      );
      const instance = await owned.runtime.loadAppModule("probe");
      const fixture = windowFixture("probe", false);
      owned.runtime.registerWindow("probe", fixture.semantic);
      const result = await owned.runtime.quitApp("probe").then(
        () => ({ ok: true }),
        (error: unknown) => ({ ok: false, error }),
      );
      expect(result).toEqual({ ok: false, error: failure });
      expect(quits).toBe(0);
      expect(await owned.runtime.loadAppModule("probe")).toBe(instance);
      await owned.runtime.dispose();
      fixture.environment.dispose();
    }
  });

  test("an app that quits forgets the window it was started from", async () => {
    const owned = harness({
      probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))),
    });
    const folder = windowFixture("folder", false);
    const never = () => new Promise<void>(() => {});
    const ends: Record<string, () => unknown> = {
      killApp: () => {
        owned.runtime.killApp("probe");
      },
      maybeQuit: () => {
        owned.runtime.maybeQuit("probe");
      },
      quitApp: () => {
        void owned.runtime.quitApp("probe").catch(() => {});
      },
    };
    for (const [name, end] of Object.entries(ends)) {
      await owned.runtime.loadAppModule("probe");
      void startFrom(folder.semantic, "probe", never);
      expect([name, startWindow("probe")]).toEqual([name, folder.semantic]);
      end();
      expect([name, startWindow("probe")]).toEqual([name, null]);
    }
    // A start that waits for that quit is a new one, and keeps its window.
    void startFrom(folder.semantic, "probe", never);
    await owned.runtime.dispose();
    expect(startWindow("probe")).toBe(folder.semantic);
    forgetStart("probe");
    folder.environment.dispose();
  });

  test("graceful quit owns close notifications, awaits lifecycle and preserves falsey failures", async () => {
    for (const failure of [undefined, new Error("owned quit failed")]) {
      const release = deferred<undefined>();
      let calls = 0;
      let swept = 0;
      let owned!: ReturnType<typeof harness>;
      owned = harness(
        {
          probe: manifest(() =>
            fixturePromise(() => ({
              create: () => ({
                onQuit() {
                  calls++;
                  return release.promise;
                },
              }),
            })),
          ),
        },
        {
          close: (window) => {
            return fixturePromise(() => {
              owned.emitClosed(window);
              return true;
            });
          },
        },
      );
      await owned.runtime.loadAppModule("probe");
      const fixture = windowFixture("probe", false);
      owned.runtime.registerWindow("probe", fixture.semantic);
      owned.runtime.getProc("probe").registerTeardown(() => swept++);
      let settled = false;
      const result = owned.runtime.quitApp("probe").then(
        () => {
          settled = true;
          return { ok: true };
        },
        (error: unknown) => {
          settled = true;
          return { ok: false, error };
        },
      );
      for (let i = 0; i < 10 && !calls; i++) {
        await Promise.resolve();
        owned.scheduler.advance(500);
      }
      expect(calls).toBe(1);
      owned.runtime.maybeQuit("probe");
      owned.scheduler.advance(500);
      expect(settled).toBe(false);
      expect(swept).toBe(0);
      release.reject(failure);
      expect(await result).toEqual({ ok: false, error: failure });
      expect(calls).toBe(1);
      expect(swept).toBe(1);
      await owned.runtime.dispose();
      fixture.environment.dispose();
    }
  });

  test("runtime disposal joins an already accepted quit hook instead of invoking it twice", async () => {
    const release = deferred<undefined>();
    let calls = 0;
    const { runtime, scheduler } = harness({
      probe: manifest(() =>
        fixturePromise(() => ({
          create: () => ({
            onQuit: () => {
              calls++;
              return release.promise;
            },
          }),
        })),
      ),
    });
    await runtime.loadAppModule("probe");
    const quit = runtime.quitApp("probe").catch((error: unknown) => error);
    for (let i = 0; i < 10 && !calls; i++) {
      await Promise.resolve();
      scheduler.advance(500);
    }
    expect(calls).toBe(1);
    let disposed = false;
    const disposal = runtime.dispose().then(() => {
      disposed = true;
    });
    expect(await quit).toBeInstanceOf(AppRuntimeDisposedError);
    expect(disposed).toBe(false);
    expect(calls).toBe(1);
    release.resolve(undefined);
    await disposal;
    expect(disposed).toBe(true);
    expect(calls).toBe(1);
  });

  test("disposal releases both a pending quit and its waiting relaunch", async () => {
    let quits = 0;
    const { runtime, scheduler } = harness({
      probe: manifest(() =>
        fixturePromise(() => ({
          create: () => ({
            onQuit: () => {
              quits++;
            },
          }),
        })),
      ),
    });
    await runtime.loadAppModule("probe");
    const quit = runtime.quitApp("probe");
    const reopened = runtime.loadAppModule("probe");
    const results = Promise.allSettled([quit, reopened]);
    await runtime.dispose();
    expect((await results).map((result) => result.status)).toEqual(["rejected", "rejected"]);
    for (const result of await results)
      if (result.status === "rejected")
        expect(result.reason).toBeInstanceOf(AppRuntimeDisposedError);
    expect(quits).toBe(1);
    expect(scheduler.size).toBe(0);
  });

  test("an old quit timer cannot destroy a killed and relaunched record", async () => {
    const scheduler = new ManualScheduler();
    let generation = 0;
    const quits: number[] = [];
    const { runtime } = harness(
      {
        probe: manifest(() =>
          fixturePromise(() => ({
            create: () => {
              const current = ++generation;
              return {
                onQuit: () => {
                  quits.push(current);
                },
              };
            },
          })),
        ),
      },
      { scheduler },
    );
    const first = await runtime.loadAppModule("probe");
    const quit = runtime.quitApp("probe");
    runtime.killApp("probe");
    const second = await runtime.loadAppModule("probe");
    scheduler.advance(500);
    await quit;
    expect(first).not.toBe(second);
    expect(await runtime.loadAppModule("probe")).toBe(second);
    expect(quits).toEqual([1]);
    await runtime.dispose();
    expect(quits).toEqual([1, 2]);
  });

  test("a detached close callback may replace its record before the old task settles", async () => {
    const scheduler = new ManualScheduler();
    let generation = 0;
    let owned!: ReturnType<typeof harness>;
    let replaceOnNotification = false;
    let replacement!: Promise<AppInstance>;
    owned = harness(
      {
        probe: manifest(() =>
          fixturePromise(() => ({
            create: () => ({ generation: ++generation }) as AppInstance,
          })),
        ),
      },
      {
        scheduler,
        processChanged: () => {
          if (!replaceOnNotification) return;
          replaceOnNotification = false;
          owned.runtime.killApp("probe");
          replacement = owned.runtime.loadAppModule("probe");
        },
      },
    );
    await owned.runtime.loadAppModule("probe");
    const { semantic, environment } = windowFixture("probe", false);
    owned.runtime.registerWindow("probe", semantic);
    replaceOnNotification = true;
    owned.emitClosed(semantic);
    const next = await replacement;
    scheduler.advance(0);
    expect(await owned.runtime.loadAppModule("probe")).toBe(next);
    expect(generation).toBe(2);
    await owned.runtime.dispose();
    environment.dispose();
  });

  test("a retained close keeps a tray-owned window available for the same-instance re-show", async () => {
    const scheduler = new ManualScheduler();
    const fixture = windowFixture("probe", false);
    let shows = 0;
    const instance: AppInstance = {
      show: () => {
        shows++;
        windowSystem(fixture.semantic).applyFrameState({
          closed: false,
          minimized: false,
          visible: true,
        });
      },
    };
    const owned = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => instance }))) },
      { scheduler },
    );
    const trayToken = {};
    await owned.runtime.loadAppModule("probe");
    owned.runtime.registerWindow("probe", fixture.semantic);
    owned.runtime.registerTrayIcon("probe", trayToken);
    windowSystem(fixture.semantic).applyFrameState({
      closed: true,
      minimized: true,
      visible: false,
    });

    owned.emitClosed(fixture.semantic, "retained");
    scheduler.advance(0);

    expect(fixture.semantic.lifecycle).toBe("mounted");
    expect(owned.runtime.appWindows("probe")).toEqual([]);
    expect(await owned.runtime.loadAppModule("probe")).toBe(instance);

    await owned.runtime.openApp("probe");
    expect(shows).toBe(1);
    expect(owned.runtime.appWindows("probe")).toEqual([fixture.semantic]);
    expect(fixture.semantic.lifecycle).toBe("mounted");

    await owned.runtime.dispose();
    fixture.environment.dispose();
  });

  test("same-id runtimes ignore stale and foreign retained or detached settlements", async () => {
    let generation = 0;
    const quits: number[] = [];
    const catalog = {
      probe: manifest(() =>
        fixturePromise(() => ({
          create: () => {
            const current = ++generation;
            return {
              generation: current,
              onQuit: () => {
                quits.push(current);
              },
            } as AppInstance;
          },
        })),
      ),
    };
    const a = harness(catalog);
    const b = harness(catalog);
    const oldA = windowFixture("probe", false);
    const windowB = windowFixture("probe", false);
    const firstA = await a.runtime.loadAppModule("probe");
    const instanceB = await b.runtime.loadAppModule("probe");
    a.runtime.registerWindow("probe", oldA.semantic);
    b.runtime.registerWindow("probe", windowB.semantic);

    a.runtime.killApp("probe");
    expect(oldA.semantic.lifecycle).toBe("disposed");
    const replacementA = await a.runtime.loadAppModule("probe");

    // The old window settles while the replacement exists but has not yet
    // registered its first window. It must not notify or discard by app id.
    const notificationsBeforeStale = a.processNotifications();
    a.emitClosed(oldA.semantic, "detached");
    a.scheduler.advance(0);

    expect(replacementA).not.toBe(firstA);
    expect(await a.runtime.loadAppModule("probe")).toBe(replacementA);
    expect(a.processNotifications()).toBe(notificationsBeforeStale);
    expect(quits).toEqual([1]);

    const windowA = windowFixture("probe", false);
    a.runtime.registerWindow("probe", windowA.semantic);
    expect(a.runtime.appWindows("probe")).toEqual([windowA.semantic]);

    // A shared close source may deliver another runtime's same-id Window.
    // Both settlement kinds are exact-identity no-ops for the foreign owner.
    const notificationsBeforeForeign = b.processNotifications();
    b.emitClosed(windowA.semantic, "retained");
    b.emitClosed(windowA.semantic, "detached");
    b.scheduler.advance(0);

    expect(b.processNotifications()).toBe(notificationsBeforeForeign);
    expect(await b.runtime.loadAppModule("probe")).toBe(instanceB);
    expect(b.runtime.appWindows("probe")).toEqual([windowB.semantic]);
    expect(windowB.semantic.lifecycle).toBe("mounted");
    expect(quits).toEqual([1]);

    await a.runtime.dispose();
    await b.runtime.dispose();
    oldA.environment.dispose();
    windowA.environment.dispose();
    windowB.environment.dispose();
  });

  test("forceful sweep disposes real recording mounts and continues after a throwing window", async () => {
    const owned = harness({
      probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))),
    });
    const first = windowFixture("probe", false);
    const second = windowFixture("probe", false);
    const firstDispose = first.semantic.dispose.bind(first.semantic);
    first.semantic.dispose = () => {
      throw new Error("detach failed");
    };
    owned.runtime.registerWindow("probe", first.semantic);
    owned.runtime.registerWindow("probe", second.semantic);

    owned.runtime.killApp("probe");

    expect(first.semantic.lifecycle).toBe("mounted");
    expect(second.semantic.lifecycle).toBe("disposed");
    expect(second.environment.mountedRoots).toBe(0);
    expect(second.renderer.unmounts).toHaveLength(1);
    expect(
      second.renderer.commands.some(
        (command) => command.type === "window-frame" && command.command.type === "detach",
      ),
    ).toBe(false);
    first.semantic.dispose = firstDispose;
    first.semantic.dispose();
    first.environment.dispose();
    second.environment.dispose();
    await owned.runtime.dispose();
  });

  test("teardown reentrancy may create a replacement without a later old-record delete", async () => {
    let runtime!: AppRuntime;
    let generation = 0;
    let replacement!: Promise<AppInstance>;
    ({ runtime } = harness({
      probe: manifest(() =>
        fixturePromise(() => ({
          create: () => ({ generation: ++generation }) as AppInstance,
        })),
      ),
    }));
    await runtime.loadAppModule("probe");
    runtime.getProc("probe").registerTeardown(() => (replacement = runtime.loadAppModule("probe")));
    runtime.killApp("probe");
    const next = await replacement;
    expect(generation).toBe(2);
    expect(await runtime.loadAppModule("probe")).toBe(next);
    await runtime.dispose();
  });

  test("disposing during an unresolved show cancels the caller and owns late rejection", async () => {
    const show = deferred<undefined>();
    const entered = deferred<undefined>();
    let quits = 0;
    const { runtime } = harness({
      probe: manifest(() =>
        fixturePromise(() => ({
          create: () => ({
            show: () => {
              entered.resolve(undefined);
              return show.promise;
            },
            onQuit: () => {
              quits++;
            },
          }),
        })),
      ),
    });
    await captureUnhandled(async () => {
      const opening = runtime.openApp("probe");
      await entered.promise;
      await runtime.dispose();
      {
        expect(opening).rejects.toBeInstanceOf(AppRuntimeDisposedError);
        await Promise.resolve();
      }
      show.reject(new Error("late show failure"));
    });
    expect(quits).toBe(1);
  });
});

// #2870: a launcher fires its launch and forgets it (the Start menu hands the
// promise to its retirement, which collects the rejection), so a launch that
// failed showed nothing. Each launch now tells the host before it rejects.
describe("launch failures", () => {
  function reportingHarness(catalog: Readonly<Record<string, AppManifest>>) {
    const alerts: LaunchFailureNotice[] = [];
    const reporter = createLaunchFailureReporter((notice) => {
      alerts.push(notice);
      return fixturePromise(() => undefined);
    });
    const quietReporter: typeof reporter = (app, error) => {
      const log = console.error;
      console.error = () => {};
      try {
        reporter(app, error);
      } finally {
        console.error = log;
      }
    };
    return { ...harness(catalog, { launchFailed: quietReporter }), alerts };
  }

  const throwingModule = (error: unknown) =>
    manifest(() =>
      fixturePromise(() => {
        throw error;
      }),
    );

  test("a module that fails to load is shown once, naming the app, by every launch", async () => {
    const launches = [
      (runtime: AppRuntime) => runtime.openApp("probe"),
      (runtime: AppRuntime) => runtime.toggleAppVisibility("probe"),
    ];
    for (const launch of launches) {
      const error = new Error("Cannot find module './index.ts'");
      const { runtime, alerts } = reportingHarness({ probe: throwingModule(error) });
      let caught: unknown = null;
      // The launcher drops the rejection, as the Start menu does.
      await launch(runtime).catch((reason: unknown) => {
        caught = reason;
      });
      expect(caught).toBe(error);
      expect(alerts).toEqual([
        { title: "Can’t open", message: "Probe couldn’t open.\n\nCannot find module './index.ts'" },
      ]);
      await runtime.dispose();
    }
  });

  test("a visual that fails to start is shown", async () => {
    const { runtime, alerts } = reportingHarness({
      probe: manifest(
        () =>
          fixturePromise(() => ({
            create: () => ({
              start: () => {
                throw new Error("no WebGL");
              },
            }),
          })),
        "wallpaper",
      ),
    });
    await runtime.startApp("probe").catch(() => {});
    expect(alerts.map((alert) => alert.message)).toEqual(["Probe couldn’t open.\n\nno WebGL"]);
    await runtime.dispose();
  });

  test("a first show that throws is shown once even when two launches share it", async () => {
    const error = new Error("mount failed");
    const { runtime, alerts } = reportingHarness({
      probe: manifest(() =>
        fixturePromise(() => ({
          create: () => ({
            show: () => {
              throw error;
            },
          }),
        })),
      ),
    });
    await Promise.allSettled([runtime.openApp("probe"), runtime.openApp("probe")]);
    expect(alerts.map((alert) => alert.message)).toEqual(["Probe couldn’t open.\n\nmount failed"]);
    await runtime.dispose();
  });

  test("an app the catalog does not carry is refused to its caller, not shown", async () => {
    // No launcher lists it: a program or handoff asked, and handles the
    // refusal (a standalone app refuses every other app this way).
    const { runtime, alerts } = reportingHarness({});
    const outcome = (value: unknown) => (value instanceof Error ? value.message : String(value));
    for (const launch of [
      () => runtime.openApp("nowhere"),
      () => runtime.toggleAppVisibility("nowhere"),
      () => runtime.startApp("nowhere"),
    ]) {
      expect(await launch().then(outcome, outcome)).toBe("Unknown app: nowhere");
    }
    expect(alerts).toEqual([]);
    await runtime.dispose();
  });

  test("a cancelled install and a launch the session ended show nothing", async () => {
    const cancelled = reportingHarness({
      probe: manifest(() =>
        fixturePromise(() => ({
          create: () => ({
            show: () => {
              throw new CancelError("probe-disc");
            },
          }),
        })),
      ),
    });
    await cancelled.runtime.openApp("probe").catch(() => {});
    expect(cancelled.alerts).toEqual([]);
    await cancelled.runtime.dispose();

    const load = deferred<AppModule>();
    const disposed = reportingHarness({ probe: manifest(() => load.promise) });
    const opening = disposed.runtime.openApp("probe");
    await disposed.runtime.dispose();
    expect(
      await opening.then(
        () => null,
        (error: unknown) => error,
      ),
    ).toBeInstanceOf(AppRuntimeDisposedError);
    load.reject(new Error("late load failure"));
    await Promise.resolve();
    expect(disposed.alerts).toEqual([]);
  });

  test("the same failure reaching the reporter twice is shown once", async () => {
    const error = new Error("shown by the app");
    const { runtime, alerts } = reportingHarness({ probe: throwingModule(error) });
    await runtime.openApp("probe").catch(() => {});
    await runtime.openApp("probe").catch(() => {});
    expect(alerts).toHaveLength(1);
    expect(launchFailureReported(error)).toBe(true);
    await runtime.dispose();
  });
});

function windowFixture(id: string, document: boolean) {
  const { environment, renderer } = recordingEnvironment();
  const semantic = new Window({ frame: { name: id, document } });
  environment.mount(semantic);
  windowSystem(semantic).configure({ app: id, instanceKey: document ? "doc-1" : null });
  return { semantic, environment, renderer };
}

describe("development replacement ownership", () => {
  test("a factory context carries one Program per process record", async () => {
    const fixture = windowFixture("probe", false);
    const programs: Program[] = [];
    let scope!: AppProcessScope;
    const instance = (): AppInstance => {
      const made: AppInstance = {};
      made.development = {
        instance: made,
        owns: (window) => window === fixture.semantic,
        release: () => {},
        adopt: async () => {},
      };
      return made;
    };
    const owned = harness(
      {
        probe: manifest(() =>
          fixturePromise(() => ({
            create: (context) => {
              programs.push(context.program);
              return instance();
            },
          })),
        ),
      },
      {
        createFactoryContext: (value, catalogContext, program) => {
          scope = value;
          return factoryContext(value, catalogContext, program);
        },
      },
    );
    await owned.runtime.loadAppModule("probe");
    scope.ownWindow(fixture.semantic);
    expect(
      await owned.runtime.replaceAppModuleForDevelopment("probe", {
        create: (context) => {
          programs.push(context.program);
          return instance();
        },
      }),
    ).toBe(true);
    // Two creates on one record: the same Program.
    expect(programs).toHaveLength(2);
    expect(programs[1]).toBe(programs[0]);
    expect(programApp(programs[0])).toBe("probe");
    expect(programTitle(programs[0])).toBe("Probe");

    // A relaunched record gets a new one.
    owned.runtime.killApp("probe");
    await owned.runtime.loadAppModule("probe");
    expect(programs).toHaveLength(3);
    expect(programs[2]).not.toBe(programs[0]);
    expect(programApp(programs[2])).toBe("probe");
    await owned.runtime.dispose();
    fixture.environment.dispose();
  });

  test("in-place replacement reuses factory context and retains scope-owned windows", async () => {
    const fixture = windowFixture("probe", false);
    const contexts: AppFactoryContext[] = [];
    let scope!: AppProcessScope;
    let releases = 0;
    let adopts = 0;

    const previous: AppInstance = {};
    previous.development = {
      instance: previous,
      owns: (window) => window === fixture.semantic,
      release: () => {
        releases++;
      },
      adopt: async () => {},
    };
    const owned = harness(
      {
        probe: manifest(() =>
          fixturePromise(() => ({
            create: (context) => {
              contexts.push(context);
              return previous;
            },
          })),
        ),
      },
      {
        createFactoryContext: (value, catalogContext, program) => {
          scope = value;
          return factoryContext(value, catalogContext, program);
        },
      },
    );
    await owned.runtime.loadAppModule("probe");
    scope.ownWindow(fixture.semantic);

    const next: AppInstance = {};
    next.development = {
      instance: next,
      owns: (window) => window === fixture.semantic,
      release: () => {},
      adopt: (window) => {
        return fixturePromise(() => {
          expect(window).toBe(fixture.semantic);
          adopts++;
        });
      },
    };
    {
      expect(
        owned.runtime.replaceAppModuleForDevelopment("probe", {
          create: (context) => {
            contexts.push(context);
            return next;
          },
        }),
      ).resolves.toBe(true);
      await Promise.resolve();
    }

    expect(contexts).toHaveLength(2);
    expect(contexts[1]).toBe(contexts[0]);
    expect({ releases, adopts }).toEqual({ releases: 1, adopts: 1 });
    expect(scope.current()).toBe(true);
    expect(scope.windows()).toEqual([fixture.semantic]);
    expect(fixture.semantic.lifecycle).toBe("mounted");

    await owned.runtime.dispose();
    fixture.environment.dispose();
  });

  test("full HMR relaunch retires an old-context probe and creates with the new scope", async () => {
    const fixture = windowFixture("probe", false);
    fixture.renderer.commandResults.push({
      type: "window-frame",
      result: {
        type: "frame",
        frame: { left: 8, top: 8, width: 160, height: 120 },
      },
    });
    const contexts: AppFactoryContext[] = [];
    const scopes: AppProcessScope[] = [];
    let previousQuits = 0;
    let probeQuits = 0;
    let nextCreates = 0;
    let shows = 0;

    const previous: AppInstance = {
      onQuit: () => {
        previousQuits++;
      },
    };
    previous.development = {
      instance: previous,
      owns: (window) => window === fixture.semantic,
      release: () => {},
      adopt: async () => {},
    };
    const owned = harness(
      {
        probe: manifest(() =>
          fixturePromise(() => ({
            create: (context) => {
              contexts.push(context);
              return previous;
            },
          })),
        ),
      },
      {
        createFactoryContext: (scope, catalogContext, program) => {
          scopes.push(scope);
          return factoryContext(scope, catalogContext, program);
        },
      },
    );
    await owned.runtime.loadAppModule("probe");
    scopes[0].ownWindow(fixture.semantic);

    const replacing = owned.runtime.replaceAppModuleForDevelopment("probe", {
      create: (context) => {
        contexts.push(context);
        nextCreates++;
        if (nextCreates === 1)
          return {
            onQuit: () => {
              probeQuits++;
            },
          };
        return {
          show: () => {
            shows++;
          },
        };
      },
    });
    owned.scheduler.advance(0);
    expect(await replacing).toBe(true);

    expect(nextCreates).toBe(2);
    expect(contexts[1]).toBe(contexts[0]);
    expect(contexts[2]).not.toBe(contexts[0]);
    expect({ previousQuits, probeQuits, shows }).toEqual({
      previousQuits: 1,
      probeQuits: 1,
      shows: 1,
    });
    expect(scopes[0].current()).toBe(false);
    expect(scopes[1].current()).toBe(true);
    expect(fixture.semantic.lifecycle).toBe("disposed");

    await owned.runtime.dispose();
    fixture.environment.dispose();
  });

  test("single-window release disposal cleans the probed instance exactly once", async () => {
    const { semantic, environment } = windowFixture("probe", false);
    let runtime!: AppRuntime;
    let nextQuits = 0;
    const previous: AppInstance = {};
    previous.development = {
      instance: previous,
      owns: () => true,
      release: () => {
        void runtime.dispose();
      },
      adopt: async () => {},
    };
    ({ runtime } = harness({
      probe: manifest(() => fixturePromise(() => ({ create: () => previous }))),
    }));
    await runtime.loadAppModule("probe");
    runtime.registerWindow("probe", semantic);
    const next: AppInstance = {
      onQuit: () => {
        nextQuits++;
      },
    };
    next.development = {
      instance: next,
      owns: () => true,
      release: () => {},
      adopt: async () => {},
    };
    await captureUnhandled(async () => {
      {
        expect(
          runtime.replaceAppModuleForDevelopment("probe", { create: () => next }),
        ).rejects.toBeInstanceOf(AppRuntimeDisposedError);
        await Promise.resolve();
      }
      await runtime.dispose();
    });
    expect(nextQuits).toBe(1);
    environment.dispose();
  });

  test("document release disposal cleans the newly created instance exactly once", async () => {
    const { semantic, environment } = windowFixture("probe", true);
    let runtime!: AppRuntime;
    let nextQuits = 0;
    const development: AppRuntimeDevelopmentHost = {
      ...emptyDevelopmentHost(),
      isInstanceWindow: () => true,
      currentPath: () => "/doc",
      stat: () => fixturePromise(() => ({ path: "/doc" })),
      releaseInstanceWindow: () => {
        void runtime.dispose();
      },
    };
    ({ runtime } = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      { development },
    ));
    await runtime.loadAppModule("probe");
    runtime.registerWindow("probe", semantic);
    await captureUnhandled(async () => {
      {
        expect(
          runtime.replaceAppModuleForDevelopment("probe", {
            create: () => ({
              openFile: async () => {},
              onQuit: () => {
                nextQuits++;
              },
            }),
          }),
        ).rejects.toBeInstanceOf(AppRuntimeDisposedError);
        await Promise.resolve();
      }
      await runtime.dispose();
    });
    expect(nextQuits).toBe(1);
    environment.dispose();
  });

  test("dispose cancels development-host loading without awaiting the external promise", async () => {
    const { semantic, environment } = windowFixture("probe", true);
    const development = deferred<AppRuntimeDevelopmentHost>();
    const { runtime } = harness(
      { probe: manifest(() => fixturePromise(() => ({ create: () => ({}) }))) },
      { development: () => development.promise },
    );
    await runtime.loadAppModule("probe");
    runtime.registerWindow("probe", semantic);
    await captureUnhandled(async () => {
      const replacing = runtime.replaceAppModuleForDevelopment("probe", {
        create: () => ({ onQuit: () => {} }),
      });
      await runtime.dispose();
      {
        expect(replacing).rejects.toBeInstanceOf(AppRuntimeDisposedError);
        await Promise.resolve();
      }
      development.reject(new Error("late development host failure"));
    });
    environment.dispose();
  });
});

test("stopping a visual cancels its pending module before it can start, without retiring a later launch", async () => {
  const load = deferred<AppModule>();
  let starts = 0;
  let active = false;
  const { runtime } = harness({ probe: manifest(() => load.promise, "saver") });
  const pending = runtime.startApp("probe");
  runtime.stopApp("probe");
  {
    expect(pending).rejects.toBeInstanceOf(AppRuntimeStaleOperationError);
    await Promise.resolve();
  }
  load.resolve({
    create: () => ({
      start() {
        starts++;
        active = true;
      },
      stop() {
        active = false;
      },
      isActive: () => active,
    }),
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(starts).toBe(0);
  await runtime.startApp("probe");
  expect(starts).toBe(1);
  expect(runtime.currentVisualId()).toBe("probe");
  await runtime.dispose();
  expect(active).toBe(false);
});

test("a saver is started by the host's runner alone, whoever asks for it", async () => {
  let active = false;
  const played: string[] = [];
  const instance = () => ({
    create: () => ({
      start: () => void (active = true),
      stop: () => void (active = false),
      isActive: () => active,
    }),
  });
  const { runtime } = harness(
    { probe: manifest(() => fixturePromise(instance), "saver") },
    { playSaver: (id) => void played.push(id) },
  );
  await runtime.openApp("probe");
  await runtime.toggleAppVisibility("probe");
  await runtime.startApp("probe");
  expect([played, active]).toEqual([["probe", "probe", "probe"], false]);
  await runtime.startVisual("probe");
  expect(active).toBe(true);
  // One that plays can still be switched off.
  await runtime.toggleAppVisibility("probe");
  expect([played.length, active]).toEqual([3, false]);
  await runtime.dispose();
});

test("a cancelled visual's late start rejection cannot retire its replacement", async () => {
  const firstStart = deferred<undefined>();
  let starts = 0;
  const { runtime } = harness({
    probe: manifest(
      () =>
        fixturePromise(() => ({
          create: () => {
            let active = false;
            return {
              start() {
                active = true;
                return ++starts === 1 ? firstStart.promise : undefined;
              },
              stop() {
                active = false;
              },
              isActive: () => active,
            };
          },
        })),
      "saver",
    ),
  });
  await captureUnhandled(async () => {
    const original = runtime.startApp("probe");
    for (let n = 0; n < 20 && !starts; n++) await Promise.resolve();
    expect(starts).toBe(1);
    runtime.stopApp("probe");
    {
      expect(original).rejects.toBeInstanceOf(AppRuntimeStaleOperationError);
      await Promise.resolve();
    }
    await runtime.startApp("probe");
    firstStart.reject(new Error("late original start"));
    await Promise.resolve();
    expect(runtime.currentVisualId()).toBe("probe");
    expect(starts).toBe(2);
    await runtime.dispose();
  });
});

test("runtime retirement waits for teardowns from a killed record without retiring its replacement twice", async () => {
  const { runtime } = harness({});
  const cleanup = deferred<undefined>();
  let oldCalls = 0;
  let newCalls = 0;
  runtime.getProc("probe").registerTeardown(() => {
    oldCalls++;
    return cleanup.promise;
  });
  runtime.killApp("probe");
  expect(oldCalls).toBe(1);
  runtime.getProc("probe").registerTeardown(() => {
    newCalls++;
  });
  let finished = false;
  const closing = runtime.dispose().then(() => {
    finished = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(finished).toBe(false);
  cleanup.resolve(undefined);
  await closing;
  expect({ oldCalls, newCalls }).toEqual({ oldCalls: 1, newCalls: 1 });
});

test("runtime disposal waits for all asynchronous teardowns and retains the original rejection", async () => {
  const { runtime } = harness({});
  const first = deferred<undefined>();
  const second = deferred<undefined>();
  const started = deferred<undefined>();
  const failure = new Error("worker retirement failed");
  runtime.getProc("probe").registerTeardown(() => first.promise);
  runtime.getProc("probe").registerTeardown(() => {
    started.resolve(undefined);
    return second.promise;
  });
  let finished = false;
  const closing = runtime.dispose().then(
    () => {
      finished = true;
      return undefined;
    },
    (error: unknown) => {
      finished = true;
      return error;
    },
  );
  await started.promise;
  first.reject(failure);
  await Promise.resolve();
  expect(finished).toBe(false);
  second.resolve(undefined);
  const result = await closing;
  expect(result).toBeInstanceOf(AggregateError);
  if (!(result instanceof AggregateError)) throw new Error("Expected disposal failure");
  expect(result.errors).toEqual([failure]);
});

test("retireApp waits for its process teardown and propagates its exact failure", async () => {
  const { runtime } = harness({});
  const cleanup = deferred<undefined>();
  const started = deferred<undefined>();
  const failure = new Error("VM close failed");
  runtime.getProc("probe").registerTeardown(() => {
    started.resolve(undefined);
    return cleanup.promise;
  });
  const closing = runtime.retireApp("probe").then(
    () => undefined,
    (error: unknown) => error,
  );
  await started.promise;
  cleanup.reject(failure);
  expect(await closing).toBe(failure);
  await runtime.dispose();
});

test("a stopped visual's asynchronous retirement stays owned after its replacement starts", async () => {
  const ended = deferred<undefined>();
  let created = 0;
  const stops: number[] = [];
  const { runtime } = harness({
    probe: manifest(
      () =>
        fixturePromise(() => ({
          create() {
            const generation = ++created;
            let active = false;
            return {
              start() {
                active = true;
              },
              isActive: () => active,
              stop() {
                active = false;
                stops.push(generation);
                return generation === 1 ? ended.promise : undefined;
              },
            };
          },
        })),
      "saver",
    ),
  });
  await runtime.startApp("probe");
  runtime.stopApp("probe");
  expect(stops).toEqual([1]);
  await runtime.startApp("probe");
  let finished = false;
  const closing = runtime.dispose().then(() => {
    finished = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(finished).toBe(false);
  ended.resolve(undefined);
  await closing;
  expect(stops).toEqual([1, 2]);
});

test("runtime disposal waits for visual stop and retains its asynchronous failure", async () => {
  const ended = deferred<undefined>();
  const started = deferred<undefined>();
  const failure = new Error("visual VM disposal failed");
  const { runtime } = harness({
    probe: manifest(
      () =>
        fixturePromise(() => ({
          create() {
            let active = false;
            return {
              start() {
                active = true;
              },
              isActive: () => active,
              stop() {
                active = false;
                started.resolve(undefined);
                return ended.promise;
              },
            };
          },
        })),
      "saver",
    ),
  });
  await runtime.startApp("probe");
  const closing = runtime.dispose().then(
    () => undefined,
    (error: unknown) => error,
  );
  await started.promise;
  ended.reject(failure);
  const result = await closing;
  expect(result).toBeInstanceOf(AggregateError);
  if (!(result instanceof AggregateError)) throw new Error("Expected disposal failure");
  expect(result.errors).toEqual([failure]);
});
