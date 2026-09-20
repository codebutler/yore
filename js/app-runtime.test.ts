import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import type { Window } from "../sdk/gui/toolkit.ts";
import type { WindowHandle } from "../sdk/platform/window.ts";
import {
  AppRuntimeDisposedError,
  AppRuntimeStaleOperationError,
  createAppRuntime,
  type AppRuntime,
  type AppRuntimeDevelopmentHost,
  type AppRuntimeOptions,
} from "./app-runtime.ts";
import type { AppInstance, AppManifest, AppModule } from "./app-registry-types.ts";

type Timer = ReturnType<typeof setTimeout>;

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
    clearTimeout: (timer) => this.tasks.delete(timer as number),
    setInterval: (callback, milliseconds) => this.add(callback, milliseconds, milliseconds),
    clearInterval: (timer) => this.tasks.delete(timer as number),
    scheduleFrame: (callback) => {
      const timer = this.add(() => callback(this.now), 16, null);
      return () => this.tasks.delete(timer as number);
    },
  };

  get size() {
    return this.tasks.size;
  }

  advance(milliseconds: number) {
    const target = this.now + milliseconds;
    while (true) {
      const next = [...this.tasks.entries()]
        .filter(([, task]) => task.due <= target)
        .sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
      if (!next) break;
      const [id, task] = next;
      this.now = task.due;
      if (task.interval === null) this.tasks.delete(id);
      else task.due += task.interval;
      task.callback();
    }
    this.now = target;
  }

  private add(callback: () => void, milliseconds: number, interval: number | null): Timer {
    const id = this.nextId++;
    this.tasks.set(id, { callback, due: this.now + milliseconds, interval });
    return id as Timer;
  }
}

function manifest(module: () => Promise<AppModule>, kind = "app"): AppManifest {
  return { label: "Probe", kind, module };
}

function emptyDevelopmentHost(): AppRuntimeDevelopmentHost {
  return {
    isInstanceWindow: () => false,
    currentPath: () => null,
    stat: async () => null,
    activeWindow: () => null,
    minimizeWindow: () => {},
    showWindowGroup: () => {},
    releaseInstanceWindow: () => {},
    instanceWindowRebuilt: async () => {},
  };
}

function harness(
  catalog: Readonly<Record<string, AppManifest>>,
  options: {
    scheduler?: ManualScheduler;
    development?: AppRuntimeDevelopmentHost | (() => Promise<AppRuntimeDevelopmentHost>);
    semanticWindow?: (handle: WindowHandle) => Window | null;
    processChanged?: () => void;
  } = {},
) {
  const scheduler = options.scheduler ?? new ManualScheduler();
  const closed = new Set<(window: WindowHandle) => void>();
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
    },
    scheduling: scheduler.scheduling,
    windows: {
      showHideMilliseconds: 500,
      frameState: () => ({ closed: false }),
      semanticWindow: options.semanticWindow ?? (() => null),
      close: async () => true,
    },
    loadDevelopmentHost: typeof development === "function" ? development : async () => development,
  });
  return {
    runtime,
    scheduler,
    emitClosed(window: WindowHandle) {
      for (const callback of closed) callback(window);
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
  test("importing the core installs no timers, listeners, or ambient runtime", () => {
    const probe = String.raw`
      const originalTimeout = globalThis.setTimeout;
      let timers = 0;
      let listeners = 0;
      globalThis.setTimeout = (...args) => { timers++; return originalTimeout(...args); };
      globalThis.addEventListener = () => { listeners++; };
      await import("./js/app-runtime.ts");
      console.log(JSON.stringify({ timers, listeners }));
      process.exit(timers === 0 && listeners === 0 ? 0 : 1);
    `;
    const result = spawnSync(process.execPath, ["-e", probe], {
      cwd: import.meta.dir + "/..",
      encoding: "utf8",
      timeout: 5_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('{"timers":0,"listeners":0}');
  });

  test("two runtimes isolate catalog overlays, services, resources, and disposal", async () => {
    let creates = 0;
    const catalog = {
      probe: manifest(async () => ({ create: () => ({ generation: ++creates }) as AppInstance })),
    };
    const a = harness(catalog);
    const b = harness(catalog);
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
      module: async () => ({
        create: () => ({
          show: async () => {},
          hide: () => {},
          isVisible: () => false,
          openFile: async () => {},
          onQuit: () => {},
        }),
      }),
    });
    expect(a.runtime.APPS.droplet).toBeDefined();
    expect(b.runtime.APPS.droplet).toBeUndefined();
    a.runtime.getProc("probe").registerTeardown(() => teardownA++);
    b.runtime.getProc("probe").registerTeardown(() => teardownB++);
    a.runtime.registerService("only-a", {
      isActive: () => true,
      quit: async () => {
        serviceQuitA++;
      },
    });
    const instanceB = await b.runtime.loadAppModule("probe");
    await a.runtime.dispose();
    expect(teardownA).toBe(1);
    expect(teardownB).toBe(0);
    expect(serviceQuitA).toBe(1);
    expect(a.listenerCount()).toBe(0);
    expect(b.listenerCount()).toBe(1);
    expect(await b.runtime.loadAppModule("probe")).toBe(instanceB);
    await b.runtime.dispose();
    expect(teardownB).toBe(1);
  });

  test("dispose promptly cancels an unresolved load and ignores either late settlement", async () => {
    for (const settle of ["resolve", "reject"] as const) {
      const module = deferred<AppModule>();
      let creates = 0;
      const { runtime } = harness({ probe: manifest(() => module.promise) });
      await captureUnhandled(async () => {
        const load = runtime.loadAppModule("probe");
        const disposed = runtime.dispose();
        await expect(load).rejects.toBeInstanceOf(AppRuntimeDisposedError);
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
      probe: manifest(async () => ({
        create: () => {
          void runtime.dispose();
          return { onQuit: () => quits++ };
        },
      })),
    }));
    await captureUnhandled(async () => {
      await expect(runtime.loadAppModule("probe")).rejects.toBeInstanceOf(AppRuntimeDisposedError);
      await runtime.dispose();
    });
    expect(quits).toBe(1);
  });

  test("a notification cannot publish an instance after killing its record", async () => {
    let runtime!: AppRuntime;
    let quits = 0;
    let killOnNotification = true;
    ({ runtime } = harness(
      { probe: manifest(async () => ({ create: () => ({ onQuit: () => quits++ }) })) },
      {
        processChanged: () => {
          if (!killOnNotification) return;
          killOnNotification = false;
          runtime.killApp("probe");
        },
      },
    ));
    await expect(runtime.loadAppModule("probe")).rejects.toBeInstanceOf(
      AppRuntimeStaleOperationError,
    );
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
      quit: async () => {
        serviceQuit++;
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
});

describe("launch transactions", () => {
  test("failed initial show and start roll back only their exact unpublished generation", async () => {
    const launchers = [
      { kind: "app", launch: (runtime: AppRuntime) => runtime.openApp("probe") },
      { kind: "app", launch: (runtime: AppRuntime) => runtime.toggleAppVisibility("probe") },
      { kind: "game", launch: (runtime: AppRuntime) => runtime.openApp("probe") },
      { kind: "game", launch: (runtime: AppRuntime) => runtime.toggleAppVisibility("probe") },
      { kind: "game", launch: (runtime: AppRuntime) => runtime.startApp("probe") },
    ];
    for (const { kind, launch } of launchers) {
      let runtime!: AppRuntime;
      let cleanups = 0;
      let quits = 0;
      let creates = 0;
      const method = kind === "app" ? "show" : "start";
      ({ runtime } = harness({
        probe: manifest(
          async () => ({
            create: () => {
              creates++;
              return {
                [method]: () => {
                  runtime.getProc("probe").registerTeardown(() => cleanups++);
                  throw new Error("mount failed");
                },
                onQuit: () => quits++,
              };
            },
          }),
          kind,
        ),
      }));
      await expect(launch(runtime)).rejects.toThrow("mount failed");
      expect({ cleanups, quits, processes: runtime.listRunningProcesses() }).toEqual({
        cleanups: 1,
        quits: 1,
        processes: [],
      });
      await expect(runtime.loadAppModule("probe")).resolves.toBeDefined();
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
      onQuit: () => quits++,
    };
    ({ runtime } = harness({ probe: manifest(async () => ({ create: () => instance })) }));
    await runtime.openApp("probe");
    await expect(runtime.openApp("probe")).rejects.toThrow("later failure");
    expect(await runtime.loadAppModule("probe")).toBe(instance);
    expect({ cleanups, quits }).toEqual({ cleanups: 0, quits: 0 });
    await runtime.dispose();
    expect({ cleanups, quits }).toEqual({ cleanups: 1, quits: 1 });
  });

  test("a concurrent successful launch commits the generation before its owner fails", async () => {
    const firstShow = deferred<void>();
    let showCalls = 0;
    let quits = 0;
    const instance: AppInstance = {
      show: () => {
        showCalls++;
        if (showCalls === 1) return firstShow.promise;
      },
      onQuit: () => quits++,
    };
    const { runtime } = harness({ probe: manifest(async () => ({ create: () => instance })) });
    const first = runtime.openApp("probe");
    await Promise.resolve();
    await runtime.openApp("probe");
    firstShow.reject(new Error("first failed"));
    await expect(first).rejects.toThrow("first failed");
    expect(await runtime.loadAppModule("probe")).toBe(instance);
    expect(quits).toBe(0);
    await runtime.dispose();
    expect(quits).toBe(1);
  });

  test("an old quit timer cannot destroy a killed and relaunched record", async () => {
    const scheduler = new ManualScheduler();
    let generation = 0;
    const quits: number[] = [];
    const { runtime } = harness(
      {
        probe: manifest(async () => ({
          create: () => {
            const current = ++generation;
            return { onQuit: () => quits.push(current) };
          },
        })),
      },
      { scheduler },
    );
    const first = await runtime.loadAppModule("probe");
    await runtime.quitApp("probe");
    runtime.killApp("probe");
    const second = await runtime.loadAppModule("probe");
    scheduler.advance(500);
    expect(first).not.toBe(second);
    expect(await runtime.loadAppModule("probe")).toBe(second);
    expect(quits).toEqual([1]);
    await runtime.dispose();
    expect(quits).toEqual([1, 2]);
  });

  test("an old close-event task cannot sweep a replacement record", async () => {
    const scheduler = new ManualScheduler();
    let generation = 0;
    const owned = harness(
      {
        probe: manifest(async () => ({
          create: () => ({ generation: ++generation }) as AppInstance,
        })),
      },
      { scheduler },
    );
    await owned.runtime.loadAppModule("probe");
    const closedHandle = {
      app: () => "probe",
      isConnected: () => false,
    } as unknown as WindowHandle;
    owned.runtime.registerWindow("probe", closedHandle);
    owned.emitClosed(closedHandle);
    owned.runtime.killApp("probe");
    const replacement = await owned.runtime.loadAppModule("probe");
    scheduler.advance(0);
    expect(await owned.runtime.loadAppModule("probe")).toBe(replacement);
    expect(generation).toBe(2);
    await owned.runtime.dispose();
  });

  test("teardown reentrancy may create a replacement without a later old-record delete", async () => {
    let runtime!: AppRuntime;
    let generation = 0;
    let replacement!: Promise<AppInstance>;
    ({ runtime } = harness({
      probe: manifest(async () => ({
        create: () => ({ generation: ++generation }) as AppInstance,
      })),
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
    const show = deferred<void>();
    const entered = deferred<void>();
    let quits = 0;
    const { runtime } = harness({
      probe: manifest(async () => ({
        create: () => ({
          show: () => {
            entered.resolve();
            return show.promise;
          },
          onQuit: () => quits++,
        }),
      })),
    });
    await captureUnhandled(async () => {
      const opening = runtime.openApp("probe");
      await entered.promise;
      await runtime.dispose();
      await expect(opening).rejects.toBeInstanceOf(AppRuntimeDisposedError);
      show.reject(new Error("late show failure"));
    });
    expect(quits).toBe(1);
  });
});

function windowFixtures(id: string, document: boolean) {
  let connected = true;
  const semantic = {
    instanceKey: () => (document ? "doc-1" : null),
    isDocument: () => document,
    frameState: () => ({ minimized: false }),
    frame: () => ({ left: 1, top: 2, width: 300, height: 200 }),
    setGeometry: () => {},
  } as unknown as Window;
  const handle = {
    app: () => id,
    group: () => null,
    clusterLead: () => true,
    isConnected: () => connected,
    remove: () => {
      connected = false;
    },
  } as unknown as WindowHandle;
  return { semantic, handle };
}

describe("development replacement ownership", () => {
  test("single-window release disposal cleans the probed instance exactly once", async () => {
    const { semantic, handle } = windowFixtures("probe", false);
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
    ({ runtime } = harness(
      { probe: manifest(async () => ({ create: () => previous })) },
      { semanticWindow: () => semantic },
    ));
    await runtime.loadAppModule("probe");
    runtime.registerWindow("probe", handle);
    const next: AppInstance = { onQuit: () => nextQuits++ };
    next.development = {
      instance: next,
      owns: () => true,
      release: () => {},
      adopt: async () => {},
    };
    await captureUnhandled(async () => {
      await expect(
        runtime.replaceAppModuleForDevelopment("probe", { create: () => next }),
      ).rejects.toBeInstanceOf(AppRuntimeDisposedError);
      await runtime.dispose();
    });
    expect(nextQuits).toBe(1);
  });

  test("document release disposal cleans the newly created instance exactly once", async () => {
    const { semantic, handle } = windowFixtures("probe", true);
    let runtime!: AppRuntime;
    let nextQuits = 0;
    const development: AppRuntimeDevelopmentHost = {
      ...emptyDevelopmentHost(),
      isInstanceWindow: () => true,
      currentPath: () => "/doc",
      stat: async () => ({ path: "/doc" }),
      releaseInstanceWindow: () => {
        void runtime.dispose();
      },
    };
    ({ runtime } = harness(
      { probe: manifest(async () => ({ create: () => ({}) })) },
      { development, semanticWindow: () => semantic },
    ));
    await runtime.loadAppModule("probe");
    runtime.registerWindow("probe", handle);
    await captureUnhandled(async () => {
      await expect(
        runtime.replaceAppModuleForDevelopment("probe", {
          create: () => ({ openFile: async () => {}, onQuit: () => nextQuits++ }),
        }),
      ).rejects.toBeInstanceOf(AppRuntimeDisposedError);
      await runtime.dispose();
    });
    expect(nextQuits).toBe(1);
  });

  test("dispose cancels development-host loading without awaiting the external promise", async () => {
    const { semantic, handle } = windowFixtures("probe", true);
    const development = deferred<AppRuntimeDevelopmentHost>();
    const { runtime } = harness(
      { probe: manifest(async () => ({ create: () => ({}) })) },
      { development: () => development.promise, semanticWindow: () => semantic },
    );
    await runtime.loadAppModule("probe");
    runtime.registerWindow("probe", handle);
    await captureUnhandled(async () => {
      const replacing = runtime.replaceAppModuleForDevelopment("probe", {
        create: () => ({ onQuit: () => {} }),
      });
      await runtime.dispose();
      await expect(replacing).rejects.toBeInstanceOf(AppRuntimeDisposedError);
      development.reject(new Error("late development host failure"));
    });
  });
});
