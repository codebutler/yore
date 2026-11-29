import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { recordingWindowEnvironment as recordingEnvironment } from "../../../gui/test-environment.ts";
import type { Window } from "../../../gui/toolkit.ts";
import type {
  AppFactoryContext,
  AppInstance,
  AppManifest,
  AppUrlIntentResult,
} from "./app-registry-types.ts";
import { AppRuntimeStaleOperationError, type AppRuntimeScheduling } from "./app-runtime.ts";
import {
  APP_CONTENT_MAX_TEXT_BYTES,
  AppContentEncodingError,
  AppContentPathError,
  AppContentTooLargeError,
  AppUrlIntentContractError,
  createDesktopAppRuntime,
} from "./desktop-runtime-composition.ts";
import {
  createSemanticWindowMounts,
  environmentDesktopWindowComposition,
} from "../../windows/internal/semantic-window-mounts.ts";
import type { WindowClosedSettlement } from "../../windows/internal/window-close-events.ts";
import { DesktopWindowSystem } from "../../windows/internal/desktop-window-system.ts";
import type { AppVfs } from "../../files/internal/vfs-instance.ts";
import { createNativeVfs } from "./native-app-vfs.ts";
import { applicationVfs } from "../../files/internal/vfs-instance.ts";

const unusedVfs = Object.freeze({}) as AppVfs;

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function runtimeScheduling(): AppRuntimeScheduling {
  return {
    setTimeout: (callback, milliseconds) => globalThis.setTimeout(callback, milliseconds),
    clearTimeout: (timer) => {
      globalThis.clearTimeout(timer);
    },
    setInterval: (callback, milliseconds) => globalThis.setInterval(callback, milliseconds),
    clearInterval: (timer) => {
      globalThis.clearInterval(timer);
    },
    scheduleFrame: () => () => {},
  };
}

async function contextHarness(options: {
  read(path: string, signal?: AbortSignal): Promise<Uint8Array>;
  openHttp(url: string): AppUrlIntentResult | PromiseLike<AppUrlIntentResult>;
  vfs?: AppVfs;
  create?(context: AppFactoryContext): AppInstance;
}) {
  const host = recordingEnvironment();
  const closed = new Set<(settlement: WindowClosedSettlement) => void>();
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
  let context!: AppFactoryContext;
  const probe: AppManifest = {
    label: "Context Probe",
    kind: "app",
    category: "tool",
    description: "Projected description",
    help: "docs/context-probe.md",
    mailKinds: ["probe-letter"],
    verbs: {
      inspect: {
        description: "Inspect a record",
        args: { id: { type: "string", mutable: true } },
        returns: { type: "record", mutable: true },
        callback: () => {},
      },
    },
    module: () =>
      fixturePromise(() => ({
        create: (value) => {
          context = value;
          return options.create?.(value) ?? {};
        },
      })),
  };
  const runtime = createDesktopAppRuntime({
    catalog: { probe },
    vfs: options.vfs ?? unusedVfs,
    events: {
      processesChanged: () => {},
      servicesChanged: () => {},
      onWindowClosed: (callback) => {
        closed.add(callback);
        return () => closed.delete(callback);
      },
    },
    scheduling: runtimeScheduling(),
    windows: {
      showHideMilliseconds: 0,
      close: async (window: Window) => windowSystem.close(window),
    },
    appContext: {
      assets: {
        read: (path, signal) => options.read(path, signal),
      },
      openHttp: (url) => options.openHttp(url),
    },
    appWindows: {
      mounts,
      windowSystem,
      show: (window) => windowSystem.show(window),
      hide: (window) => {
        windowSystem.hide(window);
      },
      close: async (window) => windowSystem.close(window),
      onBeforeClose: () => () => {},
    },
    loadDevelopmentHost: () => {
      return fixturePromise(() => {
        throw new Error("Context tests do not load a development host");
      });
    },
  });
  await runtime.loadAppModule("probe");
  return {
    get context() {
      return context;
    },
    manifest: probe,
    runtime,
    async dispose() {
      let hasFailure = false;
      let failure: unknown;
      try {
        await runtime.dispose();
      } catch (error) {
        hasFailure = true;
        failure = error;
      } finally {
        mounts.dispose();
        windowSystem.dispose();
        host.environment.dispose();
      }
      if (hasFailure) throw failure;
    },
  };
}

const unusedRead = () => fixturePromise(() => new Uint8Array());
const unavailableUrl = () =>
  fixturePromise(() =>
    Object.freeze({
      disposition: "unavailable" as const,
      reason: "web-content-unavailable" as const,
    }),
  );

describe("process-owned desktop application context", () => {
  test("same-id runtimes isolate catalog overlays and concrete content services", async () => {
    const a = await contextHarness({
      read: (path) => fixturePromise(() => new TextEncoder().encode(`a:${path}`)),
      openHttp: () =>
        fixturePromise(() =>
          Object.freeze({ disposition: "delegated" as const, target: "external-os" as const }),
        ),
    });
    const b = await contextHarness({
      read: (path) => fixturePromise(() => new TextEncoder().encode(`b:${path}`)),
      openHttp: unavailableUrl,
    });
    try {
      a.runtime.registerDynamicApp("dynamic:only-a", {
        label: "Only A",
        kind: "app",
        category: "app",
        icon: "",
        fileIcon: "",
        description: "Runtime A only",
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
      expect({
        aDynamic: a.context.catalog.list().some(({ id }) => id === "dynamic:only-a"),
        bDynamic: b.context.catalog.list().some(({ id }) => id === "dynamic:only-a"),
        aText: await a.context.content.readText("docs/shared.md"),
        bText: await b.context.content.readText("docs/shared.md"),
        aUrl: await a.context.urls.openHttp("https://example.com/a"),
        bUrl: await b.context.urls.openHttp("https://example.com/b"),
      }).toEqual({
        aDynamic: true,
        bDynamic: false,
        aText: "a:docs/shared.md",
        bText: "b:docs/shared.md",
        aUrl: { disposition: "delegated", target: "external-os" },
        bUrl: { disposition: "unavailable", reason: "web-content-unavailable" },
      });
    } finally {
      await a.dispose();
      await b.dispose();
    }
  });

  test("projects deep-frozen metadata from the live runtime overlay", async () => {
    const owned = await contextHarness({ read: unusedRead, openHttp: unavailableUrl });
    try {
      const first = owned.context.catalog.list();
      expect(first).toEqual([
        {
          id: "probe",
          label: "Context Probe",
          kind: "app",
          category: "tool",
          description: "Projected description",
          help: "docs/context-probe.md",
          dynamic: false,
          mailKinds: ["probe-letter"],
          verbs: {
            inspect: {
              description: "Inspect a record",
              args: { id: { type: "string" } },
              returns: { type: "record" },
            },
          },
        },
      ]);
      const metadata = first[0] as unknown as Record<string, unknown>;
      expect({
        list: Object.isFrozen(first),
        metadata: Object.isFrozen(first[0]),
        mailKinds: Object.isFrozen(first[0].mailKinds),
        verbs: Object.isFrozen(first[0].verbs),
        verb: Object.isFrozen(first[0].verbs?.inspect),
        args: Object.isFrozen(first[0].verbs?.inspect.args),
        arg: Object.isFrozen(first[0].verbs?.inspect.args?.id),
        hasModule: "module" in metadata,
        hasScripting: "scripting" in metadata,
      }).toEqual({
        list: true,
        metadata: true,
        mailKinds: true,
        verbs: true,
        verb: true,
        args: true,
        arg: true,
        hasModule: false,
        hasScripting: false,
      });

      const sourceVerb = requireFixture(
        owned.manifest.verbs,
        "desktop-runtime-context.test.ts:263: expected owned.manifest.verbs",
      ).inspect as {
        description: string;
        args: { id: { type: string } };
        returns: { type: string };
      };
      sourceVerb.description = "Mutated after projection";
      sourceVerb.args.id.type = "number";
      sourceVerb.returns.type = "boolean";
      expect(first[0].verbs?.inspect).toEqual({
        description: "Inspect a record",
        args: { id: { type: "string" } },
        returns: { type: "record" },
      });

      owned.runtime.registerDynamicApp("dynamic:probe", {
        label: "Dynamic Probe",
        kind: "app",
        category: "app",
        icon: "",
        fileIcon: "",
        description: "Runtime-local",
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
      expect(owned.context.catalog.list().find(({ id }) => id === "dynamic:probe")).toMatchObject({
        label: "Dynamic Probe",
        dynamic: true,
      });
      owned.runtime.unregisterDynamicApp("dynamic:probe");
      expect(owned.context.catalog.list().some(({ id }) => id === "dynamic:probe")).toBe(false);

      owned.runtime.killApp("probe");
      expect(() => owned.context.catalog.list()).toThrow(AppRuntimeStaleOperationError);
    } finally {
      await owned.dispose();
    }
  });

  test("reads bounded fatal UTF-8 without hiding asset or path failures", async () => {
    const sdkFailure = new Error("SDK index is absent");
    const seen: string[] = [];
    const owned = await contextHarness({
      read: (path) => {
        return fixturePromise(() => {
          seen.push(path);
          if (path === "docs/valid.md") return new TextEncoder().encode("Hello, \u4e16\u754c");
          if (path === "docs/large.md") return new Uint8Array(APP_CONTENT_MAX_TEXT_BYTES + 1);
          if (path === "docs/invalid.md") return Uint8Array.of(0xc3, 0x28);
          if (path === "apps/help/sdk-index.json") throw sdkFailure;
          throw new Error(`unexpected path: ${path}`);
        });
      },
      openHttp: unavailableUrl,
    });
    try {
      {
        expect(owned.context.content.readText("docs/valid.md")).resolves.toBe(
          "Hello, \u4e16\u754c",
        );
        await Promise.resolve();
      }
      {
        expect(owned.context.content.readText("docs/large.md")).rejects.toBeInstanceOf(
          AppContentTooLargeError,
        );
        await Promise.resolve();
      }
      {
        expect(owned.context.content.readText("docs/invalid.md")).rejects.toBeInstanceOf(
          AppContentEncodingError,
        );
        await Promise.resolve();
      }
      {
        expect(owned.context.content.readText("apps/help/sdk-index.json")).rejects.toBe(sdkFailure);
        await Promise.resolve();
      }
      for (const path of [
        "",
        "/docs/a.md",
        "docs//a.md",
        "docs/../a.md",
        "docs\\a.md",
        "https://example.com/a.md",
        "docs/a.md?raw=1",
        "docs/%2e%2e/a.md",
      ]) {
        {
          expect(owned.context.content.readText(path)).rejects.toBeInstanceOf(AppContentPathError);
          await Promise.resolve();
        }
      }
      expect(seen).toEqual([
        "docs/valid.md",
        "docs/large.md",
        "docs/invalid.md",
        "apps/help/sdk-index.json",
      ]);
    } finally {
      await owned.dispose();
    }
  });

  test("combines caller cancellation and invalidates an outstanding read on retirement", async () => {
    const retirementRead = deferred<Uint8Array>();
    const ignoredCallerRead = deferred<Uint8Array>();
    let retirementSignal!: AbortSignal;
    const owned = await contextHarness({
      read: (path, signal) => {
        if (path === "docs/retire.md") {
          retirementSignal = requireFixture(
            signal,
            "desktop-runtime-context.test.ts:366: expected signal",
          );
          return retirementRead.promise;
        }
        if (path === "docs/ignored-caller.md") return ignoredCallerRead.promise;
        return new Promise<Uint8Array>((_resolve, reject) => {
          requireFixture(
            signal,
            "desktop-runtime-context.test.ts:371: expected signal",
          ).addEventListener(
            "abort",
            () => {
              // Retain the original failure value in this propagation/cleanup regression.
              // oxlint-disable-next-line typescript/prefer-promise-reject-errors
              reject(
                requireFixture(signal, "desktop-runtime-context.test.ts:371: expected signal")
                  .reason,
              );
            },
            { once: true },
          );
        });
      },
      openHttp: unavailableUrl,
    });
    try {
      const caller = new AbortController();
      const callerFailure = new Error("caller stopped");
      const callerRead = owned.context.content.readText("docs/caller.md", caller.signal);
      caller.abort(callerFailure);
      {
        expect(callerRead).rejects.toBe(callerFailure);
        await Promise.resolve();
      }

      const ignoredCaller = new AbortController();
      const ignoredCallerFailure = new Error("ignored caller stopped");
      const ignoredPending = owned.context.content.readText(
        "docs/ignored-caller.md",
        ignoredCaller.signal,
      );
      ignoredCaller.abort(ignoredCallerFailure);
      ignoredCallerRead.resolve(new TextEncoder().encode("must not publish"));
      {
        expect(ignoredPending).rejects.toBe(ignoredCallerFailure);
        await Promise.resolve();
      }

      const pending = owned.context.content.readText("docs/retire.md");
      owned.runtime.killApp("probe");
      expect(retirementSignal.aborted).toBe(true);
      retirementRead.resolve(new TextEncoder().encode("late data"));
      {
        expect(pending).rejects.toBeInstanceOf(AppRuntimeStaleOperationError);
        await Promise.resolve();
      }
      {
        expect(owned.context.content.readText("docs/late.md")).rejects.toBeInstanceOf(
          AppRuntimeStaleOperationError,
        );
        await Promise.resolve();
      }
    } finally {
      await owned.dispose();
    }
  });

  test("a recreated same-id process cannot revive its retired context", async () => {
    const owned = await contextHarness({
      read: (path) => fixturePromise(() => new TextEncoder().encode(path)),
      openHttp: unavailableUrl,
    });
    try {
      const retired = owned.context;
      owned.runtime.killApp("probe");
      await owned.runtime.loadAppModule("probe");
      const current = owned.context;
      expect(current).not.toBe(retired);
      expect(current.catalog.list().map(({ id }) => id)).toEqual(["probe"]);
      {
        expect(current.content.readText("docs/current.md")).resolves.toBe("docs/current.md");
        await Promise.resolve();
      }
      {
        expect(current.urls.openHttp("https://example.com/current")).resolves.toEqual({
          disposition: "unavailable",
          reason: "web-content-unavailable",
        });
        await Promise.resolve();
      }

      expect(() => retired.catalog.list()).toThrow(AppRuntimeStaleOperationError);
      {
        expect(retired.content.readText("docs/stale.md")).rejects.toBeInstanceOf(
          AppRuntimeStaleOperationError,
        );
        await Promise.resolve();
      }
      {
        expect(retired.urls.openHttp("https://example.com/stale")).rejects.toBeInstanceOf(
          AppRuntimeStaleOperationError,
        );
        await Promise.resolve();
      }
    } finally {
      await owned.dispose();
    }
  });

  test("awaits an admitted VFS save before retiring its exact process scope", async () => {
    const rootDirectory = mkdtempSync(join(tmpdir(), "yore-app-vfs-lifecycle-"));
    const ownedVfs = createNativeVfs({
      rootDirectory,
      catalog: { probe: { label: "Context Probe", kind: "app", category: "tool" } },
    });
    await ownedVfs.init();
    const source = applicationVfs(ownedVfs);
    const writeEntered = deferred<undefined>();
    const releaseWrite = deferred<undefined>();
    const delayedVfs = Object.freeze({
      ...source,
      async write(...args: Parameters<AppVfs["write"]>) {
        writeEntered.resolve(undefined);
        await releaseWrite.promise;
        return source.write(...args);
      },
    }) satisfies AppVfs;
    let hookContext!: AppFactoryContext;
    const owned = await contextHarness({
      read: unusedRead,
      openHttp: unavailableUrl,
      vfs: delayedVfs,
      create: (context) => {
        hookContext = context;
        return {
          show: () => context.windows.mount({ app: "probe", title: "probe", body: [] }),
          async onQuit() {
            await context.vfs.write("/Home/Documents/accepted-save.txt", {
              type: "file",
              body: "saved-before-retirement",
            });
            // Deliberately prove falsey lifecycle failures survive the
            // quiescence boundary without skipping resource cleanup.
            // Retain the original failure value in this propagation/cleanup regression.
            // oxlint-disable-next-line typescript/only-throw-error
            throw 0;
          },
        };
      },
    });
    try {
      await owned.runtime.openApp("probe");
      expect(owned.runtime.appWindows("probe")).toHaveLength(1);
      expect({
        hasInit: "init" in hookContext.vfs,
        hasDispose: "dispose" in hookContext.vfs,
        frozen: Object.isFrozen(hookContext.vfs),
      }).toEqual({ hasInit: false, hasDispose: false, frozen: true });

      const disposal = owned.runtime.dispose();
      expect(owned.runtime.dispose()).toBe(disposal);
      await writeEntered.promise;
      // Public runtime admission is closed, but this captured hook's exact
      // scope remains current until its accepted save settles.
      {
        expect(hookContext.vfs.stat("/Home/Documents")).resolves.toBeTruthy();
        await Promise.resolve();
      }
      expect(owned.runtime.appWindows("probe")).toHaveLength(1);
      releaseWrite.resolve(undefined);

      let failure: unknown;
      try {
        await disposal;
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure as AggregateError).errors).toEqual([0]);
      expect(owned.runtime.appWindows("probe")).toHaveLength(0);
      expect(() => hookContext.vfs.stat("/Home/Documents")).toThrow(AppRuntimeStaleOperationError);
      expect(await ownedVfs.read("/Home/Documents/accepted-save.txt")).toMatchObject({
        body: "saved-before-retirement",
      });
    } finally {
      releaseWrite.resolve(undefined);
      await owned.dispose().catch(() => {});
      await ownedVfs.dispose();
    }
  });

  test("a recreated same-id process cannot reuse the retired VFS capability", async () => {
    const rootDirectory = mkdtempSync(join(tmpdir(), "yore-app-vfs-recreate-"));
    const ownedVfs = createNativeVfs({
      rootDirectory,
      catalog: { probe: { label: "Context Probe", kind: "app", category: "tool" } },
    });
    await ownedVfs.init();
    const owned = await contextHarness({
      read: unusedRead,
      openHttp: unavailableUrl,
      vfs: applicationVfs(ownedVfs),
    });
    try {
      const retired = owned.context.vfs;
      const retiredEvents: unknown[] = [];
      retired.watch("/Home/Documents", (event) => retiredEvents.push(event));
      await retired.write("/Home/Documents/generation.txt", {
        type: "file",
        body: "first",
      });
      expect(retiredEvents).toHaveLength(1);
      retiredEvents.length = 0;
      owned.runtime.killApp("probe");
      await owned.runtime.loadAppModule("probe");
      const current = owned.context.vfs;
      expect(current).not.toBe(retired);
      ownedVfs.invalidate("/Home/Documents/generation.txt", { kind: "after-recreation" });
      expect(retiredEvents).toHaveLength(0);
      expect(() => retired.stat("/Home/Documents/generation.txt")).toThrow(
        AppRuntimeStaleOperationError,
      );
      {
        expect(current.read("/Home/Documents/generation.txt")).resolves.toMatchObject({
          body: "first",
        });
        await Promise.resolve();
      }
    } finally {
      await owned.dispose();
      await ownedVfs.dispose();
    }
  });

  test("normalizes finite URL results and revalidates the exact process after await", async () => {
    const routed: string[] = [];
    const route = deferred<AppUrlIntentResult>();
    let mode: "return" | "throw" | "invalid" | "defer" = "return";
    const routeFailure = new Error("content route failed");
    const owned = await contextHarness({
      read: unusedRead,
      openHttp: (url) => {
        routed.push(url);
        if (mode === "throw") throw routeFailure;
        if (mode === "invalid") {
          // Deliberately malformed host result exercises the runtime rejection boundary.
          return { disposition: "opened", target: "external-os" } as unknown as AppUrlIntentResult;
        }
        if (mode === "defer") return route.promise;
        return {
          disposition: "delegated",
          target: "external-os",
          mutable: true,
        } as AppUrlIntentResult;
      },
    });
    try {
      const result = await owned.context.urls.openHttp("https://example.com/help");
      expect(result).toEqual({ disposition: "delegated", target: "external-os" });
      expect(Object.isFrozen(result)).toBe(true);
      expect(routed).toEqual(["https://example.com/help"]);

      {
        expect(owned.context.urls.openHttp("file:///etc/passwd")).rejects.toBeInstanceOf(
          AppUrlIntentContractError,
        );
        await Promise.resolve();
      }
      expect(routed).toHaveLength(1);

      mode = "throw";
      {
        expect(owned.context.urls.openHttp("https://example.com/error")).rejects.toBe(routeFailure);
        await Promise.resolve();
      }

      mode = "invalid";
      {
        expect(
          owned.context.urls.openHttp("https://example.com/invalid-result"),
        ).rejects.toBeInstanceOf(AppUrlIntentContractError);
        await Promise.resolve();
      }

      mode = "defer";
      const pending = owned.context.urls.openHttp("https://example.com/late");
      owned.runtime.killApp("probe");
      route.resolve(Object.freeze({ disposition: "opened", target: "in-process-content" }));
      {
        expect(pending).rejects.toBeInstanceOf(AppRuntimeStaleOperationError);
        await Promise.resolve();
      }
    } finally {
      await owned.dispose();
    }
  });
});
