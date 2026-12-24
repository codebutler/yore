// The standalone app's own composition: one app, the window system and the
// files, and only the optional bindings it is given.

import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Box, Window } from "../../../sdk/gui/toolkit.ts";
import { recordingWindowEnvironment } from "../../../sdk/gui/test-environment.ts";
import { bunRealFileOperations } from "../../../sdk/platform/native/real-files.ts";
import { bindStorageHost } from "../../../sdk/platform/storage-host.ts";
import { bindLifecycleHost } from "../../../sdk/platform/lifecycle.ts";
import type { AppManifest, AppFactoryContext } from "../../../sdk/system/apps.ts";
import { appWindows, getProc, loadAppModule, openApp, quitApp } from "../../../sdk/system/apps.ts";
import { createRealFileSystem } from "../../../sdk/system/files/internal/real-file-system.ts";
import { toolkitApp } from "../../../sdk/system/windows/toolkit-app.ts";
import { environmentRootHost } from "../../../sdk/system/windows/internal/semantic-window-mounts.ts";
import { createNativeStorage } from "../../../scripts/native/storage.ts";
import { inspectImportGraph } from "../../../scripts/renderer/import-graph.mjs";
import { testHostPlatform } from "../../test-host-platform.ts";
import { closeWindow, hideWindowGroup } from "../../../sdk/system/windows.ts";
import {
  setWindowCloseAction,
  setWindowClosePrompt,
} from "../../../sdk/system/windows/internal/window-policy-state.ts";
import { createOpenRequests } from "./open-requests.ts";
import { createSingleAppRuntime, type SingleAppBinding } from "./runtime.ts";
import { hostServicesOf } from "../../../sdk/gui/internal/host-services.ts";
import { bindPdfEngine, type PdfEngine } from "../../../sdk/platform/pdf.ts";

const ROOT = resolve(import.meta.dir, "../../..");

/** The message a call fails with, thrown or rejected; null when it succeeds. */
async function failure(call: () => unknown): Promise<string | null> {
  try {
    await call();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A minimal app with one toolkit window, recording when it quits. */
function fixtureApp(log: string[], onCreate?: (context: AppFactoryContext) => void): AppManifest {
  return {
    label: "Probe",
    kind: "app",
    module: () =>
      Promise.resolve({
        create: (context: AppFactoryContext) => {
          onCreate?.(context);
          return toolkitApp(
            context,
            { app: "probe", title: "Probe", singleton: true, width: 200, height: 120 },
            (window) => {
              window.child(new Box());
              return window;
            },
            {
              onQuit: () => {
                log.push("quit");
              },
            },
          );
        },
      }),
  };
}

async function fixture(
  bindings: readonly SingleAppBinding[],
  log: string[] = [],
  onCreate?: (context: AppFactoryContext) => void,
) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "yore-single-app-")));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const home = join(directory, "home");
  await mkdir(join(home, "Documents"), { recursive: true });
  const profile = join(directory, "profile");
  await mkdir(profile);
  const prefs = createNativeStorage(profile);
  const releaseStorage = bindStorageHost(prefs);
  cleanups.push(() => {
    releaseStorage();
    prefs.dispose();
  });
  // No host services of its own: the runtime attaches the app's.
  const screen = recordingWindowEnvironment(800, 600, { host: null });
  cleanups.push(() => {
    screen.environment.dispose();
  });
  const timer = setInterval(() => {
    screen.scheduler.advance(16);
  }, 16);
  cleanups.push(() => {
    clearInterval(timer);
  });
  const files = createRealFileSystem({
    ops: { ...bunRealFileOperations(() => Promise.resolve(null)), homeDirectory: () => home },
    appDataRoot: join(directory, "support"),
    closed: { yore: [] },
  });
  const runtime = await createSingleAppRuntime({
    app: { id: "probe", manifest: fixtureApp(log, onCreate) },
    environment: screen.environment,
    root: environmentRootHost(screen.environment),
    files,
    platform: testHostPlatform({ isApple: true }).platform,
    bindings,
  });
  cleanups.push(() => runtime.dispose());
  return Object.assign(runtime, { environment: screen.environment });
}

test("the app opens and its window registers", async () => {
  const runtime = await fixture([]);
  await runtime.open();
  for (let i = 0; i < 100 && !runtime.windows.frontmost("probe"); i++) await Bun.sleep(10);
  expect(runtime.windows.frontmost("probe")?.app()).toBe("probe");
  expect(appWindows("probe").length).toBe(1);
  expect(await runtime.requestQuit()).toBe(true);
  expect(runtime.signal.aborted).toBe(true);
});

/** The queue of what the app is to open, as presentation.ts wires it. */
function openQueue(runtime: { readonly signal: AbortSignal }) {
  const opened: string[] = [];
  const requests = createOpenRequests(
    {
      file: (path) => {
        opened.push(path);
        return Promise.resolve();
      },
      url: () => Promise.resolve(),
      command: () => Promise.resolve(),
    },
    (error) => {
      throw error;
    },
    () => getProc("probe").ending(),
  );
  runtime.signal.addEventListener("abort", () => {
    requests.end();
  });
  requests.ready();
  return { opened, requests };
}

async function openedProbe(isMade = false) {
  const runtime = await fixture([]);
  await runtime.open();
  for (let i = 0; i < 100 && !appWindows("probe").length; i++) await Bun.sleep(10);
  let [win] = appWindows("probe");
  if (!win) throw new Error("the app opened no window");
  if (isMade) {
    // The app's only window is one built in code, whose Unload saves.
    const first = win;
    win = new Window().title("Made").onUnload(() => Bun.sleep(50));
    await win.show(null, undefined, undefined, { app: "probe" }, runtime.environment);
    await closeWindow(first);
    for (let i = 0; i < 100 && getProc("probe").ending(); i++) await Bun.sleep(10);
    expect(appWindows("probe")).toEqual([win]);
  }
  return { runtime, win, ...openQueue(runtime) };
}

const MADE = "its last window, made by a program, ";
const ENDS: Record<string, (win: Window) => unknown> = {
  [`${MADE}is closed`]: (win) => closeWindow(win),
  [`${MADE}closes itself`]: (win) => win.close(),
  "its last window is closed": (win) => closeWindow(win),
  "its last window is closed and saves first": (win) => {
    setWindowCloseAction(win, async () => {
      await Bun.sleep(50);
      return "continue-default" as const;
    });
    return closeWindow(win);
  },
  "its last window is hidden for good": (win) => {
    hideWindowGroup(win);
  },
  "it quits (its tray menu, a script, the media keys, SIGTERM)": () => quitApp("probe"),
};
for (const [how, leave] of Object.entries(ENDS))
  test(`the app takes nothing more from the moment ${how}`, async () => {
    const { runtime, win, opened, requests } = await openedProbe(how.startsWith(MADE));
    await requests.push({ kind: "file", value: "/before" });
    const taken: string[] = [];
    const left = leave(win);
    // At every moment up to the end, the first included.
    let asked = 0;
    while (!runtime.signal.aborted && asked < 1000) {
      expect(getProc("probe").ending()).not.toBeNull();
      const n = String(asked++);
      void requests.stays().then(() => taken.push(`start ${n}`));
      void requests.push({ kind: "file", value: n }).then(() => taken.push(`file ${n}`));
      await Bun.sleep(1);
    }
    await left;
    expect(runtime.signal.aborted).toBe(true);
    await Bun.sleep(20);
    expect(asked).toBeGreaterThan(1);
    expect(taken).toEqual([]);
    expect(opened).toEqual(["/before"]);
  });

test("a quit that a window refuses opens what came while it asked", async () => {
  const { runtime, win, opened, requests } = await openedProbe();
  let answer: (closes: boolean) => void = () => {};
  setWindowClosePrompt(win, () => new Promise((done) => (answer = done)));
  const quit = runtime.requestQuit();
  const file = requests.push({ kind: "file", value: "/during" });
  await Bun.sleep(20);
  expect(opened).toEqual([]);
  answer(false);
  expect(await quit).toBe(false);
  await file;
  expect(opened).toEqual(["/during"]);
  expect(getProc("probe").ending()).toBeNull();
  setWindowClosePrompt(win, null);
});

test("the app hears the host's suspend through its factory context", async () => {
  const hides = new Set<() => void>();
  const releaseLifecycle = bindLifecycleHost({
    onUnhandledRejection: () => () => {},
    onPageHide: (callback) => {
      hides.add(callback);
      return () => {
        hides.delete(callback);
      };
    },
    isPageHidden: () => false,
    onVisibilityChange: () => () => {},
  });
  cleanups.push(releaseLifecycle);
  const log: string[] = [];
  const runtime = await fixture([], log, (context) => {
    context.lifecycle.onSuspend(() => {
      log.push("suspend");
    });
  });
  await runtime.open();
  for (const hide of hides) hide();
  expect(log).toEqual(["suspend"]);
});

test("another app is not available in a standalone app, not unknown", async () => {
  await fixture([]);
  expect(await failure(() => openApp("other"))).toBe("other is not available in a standalone app");
  expect(await failure(() => loadAppModule("other"))).toBe(
    "other is not available in a standalone app",
  );
});

test("dispose quits the app first, then releases the bindings in reverse, once", async () => {
  const log: string[] = [];
  const binding =
    (name: string): SingleAppBinding =>
    async () => {
      await Bun.sleep(1);
      log.push(`bind ${name}`);
      return () => {
        log.push(`release ${name}`);
      };
    };
  const runtime = await fixture([binding("a"), binding("b"), binding("c")], log);
  await runtime.open();
  await Promise.all([runtime.dispose(), runtime.dispose()]);
  await runtime.dispose();
  expect(log).toEqual([
    "bind a",
    "bind b",
    "bind c",
    "quit",
    "release c",
    "release b",
    "release a",
  ]);
});

test("a binding that fails while starting releases only what was bound", async () => {
  const log: string[] = [];
  const bound =
    (name: string): SingleAppBinding =>
    () => {
      log.push(`bind ${name}`);
      return () => {
        log.push(`release ${name}`);
      };
    };
  const failing: SingleAppBinding = async () => {
    await Bun.sleep(1);
    log.push("bind broken");
    throw new Error("the binding broke");
  };
  const never: SingleAppBinding = () => {
    log.push("bind never");
    return () => {
      log.push("release never");
    };
  };
  expect(await failure(() => fixture([bound("a"), bound("b"), failing, never], log))).toBe(
    "the binding broke",
  );
  expect(log).toEqual(["bind a", "bind b", "bind broken", "release b", "release a"]);
  // The runtime it started is gone: the app runtime is unbound again.
  expect(await failure(() => openApp("probe"))).toBe("Application runtime has not been composed");
});

test("the runtime imports none of the desktop's services", () => {
  // Never reached at all: the desktop's app providers and its sessions.
  const unreachable = [
    "shell/app-providers.ts",
    "shell/wrap-app-provider.ts",
    "shell/file-manager/external-drop.ts",
    "sdk/platform/media.ts",
    "sdk/system/files/internal/magic.ts",
  ];
  // Not imported by the runtime itself (sdk/system/windows.ts and dialog.ts
  // still reach them; the build's graph analysis is what prunes those).
  const notDirect = ["sdk/system/speech/", "sdk/system/files/internal/file-transfer.ts"];
  const own = ["shell/platforms/macos-app/runtime.ts", "shell/core-host-services.ts"];
  const graph = inspectImportGraph({
    root: ROOT,
    entries: ["shell/platforms/macos-app/runtime.ts"],
    forbidden: (name: string) => unreachable.some((path) => name.startsWith(path)),
    trusted: (name: string) => name.startsWith("vendor/") || name.startsWith("node_modules/"),
    traverseTypeOnly: false,
  });
  expect(graph.failures.filter((line) => line.includes("forbidden dependency"))).toEqual([]);
  expect(
    graph.edges
      .filter(
        (edge) => own.includes(edge.from) && notDirect.some((path) => edge.to.startsWith(path)),
      )
      .map((edge) => `${edge.from} -> ${edge.to}`),
  ).toEqual([]);
});

test("PdfPages opens documents with the PDF engine a binding bound", async () => {
  const engine: PdfEngine = {
    open: () => Promise.reject(new Error("the bound engine")),
    rasterize: () => Promise.reject(new Error("the bound engine")),
    textRuns: () => Promise.reject(new Error("the bound engine")),
  };
  const { environment } = await fixture([() => bindPdfEngine(engine)]);
  // The engine PdfPages opens with is the one the Skia page draws with.
  expect(hostServicesOf(environment).sessions?.pdf()).toBe(engine);
});

test("a host service no binding filled, and the engines, are not available in a standalone app", async () => {
  const { environment } = await fixture([]);
  const services = hostServicesOf(environment);
  const message = "is not available in a standalone app";
  expect(
    await failure(() =>
      services.externalFiles?.import([{ name: "a", mime: "", bytes: new Uint8Array() }]),
    ),
  ).toContain(message);
  // Float is offered, and says why it cannot float.
  expect(services.dockFloat?.available()).toBe(true);
  expect(
    await failure(() =>
      services.dockFloat?.open({ title: "Panel", width: 100, height: 100, owner: null } as never),
    ),
  ).toContain(message);
  expect(await failure(() => services.sessions?.pdf()?.open(new Uint8Array(), {} as never))).toBe(
    "Opening PDF documents is not available in a standalone app",
  );
  const engine = services.sessions?.engine("doom");
  expect(
    await failure(() =>
      engine?.start(
        {} as never,
        {} as never,
        {} as never,
        new AbortController().signal,
        {} as never,
      ),
    ),
  ).toBe("The doom engine is not available in a standalone app");
});

test("a binding fills a host service for as long as it is bound", async () => {
  const imported: string[] = [];
  const runtime = await fixture([
    (host) =>
      host.provide("externalFiles", {
        import: (files) => {
          imported.push(...files.map((file) => file.name));
          return Promise.resolve(["/dropped"]);
        },
        reportError() {},
      }),
  ]);
  const services = hostServicesOf(runtime.environment);
  expect(
    await services.externalFiles?.import([
      { name: "a.txt", mime: "text/plain", bytes: new Uint8Array() },
    ]),
  ).toEqual(["/dropped"]);
  expect(imported).toEqual(["a.txt"]);
  await runtime.dispose();
  expect(
    await failure(() =>
      services.externalFiles?.import([{ name: "b", mime: "", bytes: new Uint8Array() }]),
    ),
  ).toContain("is not available in a standalone app");
});
