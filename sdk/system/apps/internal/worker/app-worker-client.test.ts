import { rejects } from "node:assert/strict";
import { fixturePromise } from "../../../../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../../../std/testing/required.ts";
import { requiredProperty as requiredFixtureProperty } from "../../../../std/testing/required.ts";
import { required as requiredFixture } from "../../../../std/testing/required.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
// The app-worker runtime end to end, in a real Bun Worker (#1973 § 11):
// Tips' own program in the worker, its window a ShadowTree under the
// RecordingRenderer on this side, its files and quitApp calls answered by
// fakes. Then the liveness probe against a fixture that spins.

import { expect, test } from "bun:test";
import { PNG } from "pngjs";
import {
  createSyncRectRead,
  waitForSyncRectRead,
} from "../../../../gui/internal/app-worker-sync-read.ts";
import type { OwnedHostWorker } from "../../../../platform/host-worker.ts";
import type { MainMessage, WorkerMessage } from "../../../../gui/internal/app-worker-protocol.ts";
import type { WidgetEvent, WidgetId } from "../../../../platform/renderer/types.ts";
import { RecordingRenderer, type WidgetNode } from "../../../../gui/widget-kernel.ts";
import { describeWidget } from "../../../../gui/internal/widget-path.ts";
import { Window, windowSystem } from "../../../../gui/internal/widgets/window.ts";
import { windowFrameNode } from "../../../../gui/internal/window-frame/frame-node.ts";
import {
  ownFrameEndPatchDrain,
  drainHeldWindowPatch,
  holdWindowPresentation,
  windowPresentationHeld,
  setFramePatchDrainCapable,
} from "../../../../platform/window-work.ts";
import type { AppFactoryContext, AppWindowContext } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import { spawnAppWorker, type AppWorkerHandle } from "./app-worker-client.ts";
import { setShortcutPlatform } from "../../../../gui/shortcuts.ts";
import { bindTestStorage } from "../../../../platform/storage-test-fixture.ts";
import { bindPortableLinkBase } from "../../../../platform/portable-link-base.ts";
import {
  vfsAppDataFolder,
  vfsAppDataRoot,
  vfsFolder,
} from "../../../files/internal/vfs-folders.ts";

function isCallable(value: unknown): value is (...args: never[]) => unknown {
  return typeof value === "function";
}

/** Capture one advertised worker RPC while retaining its original receiver. */
function fixtureMethod(object: object, key: string): (...args: unknown[]) => unknown {
  const method: unknown = Reflect.get(object, key);
  if (typeof method !== "function") throw new Error(`Missing fixture method: ${key}`);
  return (...args) => {
    const result: unknown = Reflect.apply(method, object, args);
    return result;
  };
}

const TIPS_ENTRY = new URL("../../../../../apps/tips/index.ts", import.meta.url).href;
const FIXTURE_ENTRY = new URL("./app-worker.fixture.ts", import.meta.url).href;

test("a worker receives the browser-tab shortcut hint policy", async () => {
  setShortcutPlatform("mac", true);
  const desktop = fakeDesktop("fixture-shortcut");
  const handle = spawnAppWorker({
    app: "fixture-shortcut",
    entry: FIXTURE_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => {
        return fixturePromise(() => {});
      },
      killApp: () => {},
      openApp: () => {
        return fixturePromise(() => {});
      },
      isAppWindowVisible: () => false,
    },
    onDeath: () => {},
  });
  try {
    await handle.ready;
    const instance = requiredFixtureProperty(
      handle.module,
      "create",
      "Missing test capability: create",
    ).create(desktop.context);
    const shortcutInstance = requiredFixtureProperty(
      instance,
      "reservedShortcutHint",
      "Missing test capability: reservedShortcutHint",
    );
    const reservedShortcutHint: unknown = shortcutInstance.reservedShortcutHint;
    if (!isCallable(reservedShortcutHint)) {
      throw new Error("Test capability reservedShortcutHint is not callable");
    }
    expect(await Reflect.apply(reservedShortcutHint, shortcutInstance, [])).toEqual({
      chords: ["mod+n"],
      hint: "⌥⌘N",
    });
  } finally {
    await handle.terminate();
    setShortcutPlatform("other");
  }
}, 60_000);

// Generous: CI shares a loaded host, and the first condition includes the
// worker spawn and Tips' whole import graph.
async function until(condition: () => boolean, ms = 15_000): Promise<void> {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > ms) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function find(node: WidgetNode, test: (node: WidgetNode) => boolean): WidgetNode | null {
  if (test(node)) return node;
  for (const child of node.childNodes) {
    const found = find(child, test);
    if (found) return found;
  }
  return null;
}

interface Desktop {
  readonly renderer: RecordingRenderer;
  readonly windows: Window[];
  readonly writes: unknown[][];
  readonly removes: string[];
  readonly quits: string[];
  startupEntries: Array<{ name: string }>;
  readonly context: AppFactoryContext;
  readonly log: string[];
}

function fakeDesktop(app: string, frameDrainCapable = false): Desktop {
  const renderer = new RecordingRenderer();
  const windows: Window[] = [];
  const writes: unknown[][] = [];
  const removes: string[] = [];
  const quits: string[] = [];
  const log: string[] = [];
  const desktop: Desktop = {
    renderer,
    windows,
    writes,
    removes,
    quits,
    startupEntries: [],
    log,
    get context() {
      return context;
    },
  };
  const windowContext: AppWindowContext = {
    async mount(manifest: WindowManifest) {
      const existing = windows.find((w) => w.getTitle() === manifest.title);
      if (existing && manifest.singleton) return existing;
      const win = new Window({
        frame: { name: manifest.title, noResize: manifest.noResize, utility: manifest.utility },
      });
      win.mount(renderer, `desktop:${String(windows.length)}`);
      if (frameDrainCapable) {
        const frameId = windowFrameNode(win).id;
        setFramePatchDrainCapable(frameId, true);
        win.own(() => {
          setFramePatchDrainCapable(frameId, false);
        });
      }
      windowSystem(win).reveal(false);
      windows.push(win);
      win.own(() => windows.splice(windows.indexOf(win), 1));
      await manifest.setup?.(win);
      log.push("mounted");
      return win;
    },
    windows: () => windows.slice(),
    frontmost: () => windows[0] ?? null,
    show: (win) => {
      log.push("show");
      windowSystem(win).applyFrameState({ visible: true, minimized: false });
    },
    hide: (win) => {
      log.push("hide");
      windowSystem(win).applyFrameState({ minimized: true });
    },
    close: () => fixturePromise(() => true),
    onBeforeClose: () => () => {},
  };
  const context: AppFactoryContext = Object.freeze({
    appId: app,
    windows: windowContext,
    vfs: {
      // The page's named folders, the Yore VFS's: the worker is told them at
      // init and answers files.folder / appDataFolder from them.
      folder: vfsFolder,
      appDataFolder: vfsAppDataFolder,
      appDataRoot: vfsAppDataRoot,
      list: (path: string) =>
        fixturePromise(() => (path === vfsAppDataFolder("startup") ? desktop.startupEntries : [])),
      write: (...args: unknown[]) => {
        return fixturePromise(() => {
          writes.push(args);
          return {};
        });
      },
      remove: (path: string) => {
        return fixturePromise(() => {
          removes.push(path);
        });
      },
    } as unknown as AppFactoryContext["vfs"],
    catalog: { list: () => [] },
    content: { readText: () => fixturePromise(() => "") },
    urls: {
      openHttp: () =>
        fixturePromise(() => ({ disposition: "delegated", target: "external-os" }) as const),
    },
    lifecycle: { onSuspend: () => () => {} },
  });
  return desktop;
}

const press = (id: WidgetId): WidgetEvent => ({
  type: "press",
  id,
  button: 0,
  clientX: 4,
  clientY: 4,
  clickCount: 1,
  bounds: { left: 0, top: 0, right: 18, bottom: 18, width: 18, height: 18 },
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
});

test("Tips runs in a worker: its window, its buttons, its checkbox and its Close all cross", async () => {
  const desktop = fakeDesktop("tips");
  const deaths: Error[] = [];
  const handle: AppWorkerHandle = spawnAppWorker({
    app: "tips",
    entry: TIPS_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: (id) => fixturePromise(() => void desktop.quits.push(id)),
      killApp: () => {},
      openApp: () => {
        return fixturePromise(() => {});
      },
      isAppWindowVisible: () => desktop.windows.some((w) => !w.isMinimized()),
    },
    onDeath: (error) => void deaths.push(error),
  });
  try {
    const instance = requiredFixtureProperty(
      handle.module,
      "create",
      "Missing test capability: create",
    ).create(desktop.context);
    await requiredFixtureProperty(instance, "show", "Missing test capability: show").show();
    expect(desktop.log).toEqual(["mounted", "show"]);
    const win = desktop.windows[0];
    await until(() => find(win, (n) => n.state.content.text === "Did You Know…") !== null);
    const next = requireFixture(
      find(win, (n) => n.kind === "button" && n.state.content.text === "Next Tip"),
      'app-worker-client.test.ts:190: expected find(win, (n) => n.kind === "button" && n.state.content.text === "Next Tip")',
    );
    const tip = requiredFixture(
      find(win, (n) => n.kind === "text" && (n.state.content.text?.length ?? 0) > 40),
      'Missing test fixture: find(win, (n) => n.kind === "text" && (n.state.content.text?.length ?? 0) > 40)',
    );
    // The page has a stand-in; the worker knows the widget's class.
    const steps = await describeWidget(next);
    expect(steps.at(-1)).toMatchObject({ type: "Button", label: "Next Tip" });
    expect(steps.some((step) => step.type === "Window")).toBe(true);
    const before = tip.state.content.text;
    desktop.renderer.emit(press(next.id));
    await until(() => tip.state.content.text !== before);
    expect(tip.state.content.text).not.toBe(before);
    expect(
      requiredFixtureProperty(
        instance,
        "isVisible",
        "Missing test capability: isVisible",
      ).isVisible(),
    ).toBe(true);

    // The checkbox: main's controller toggles it, the worker writes the alias.
    const box = requireFixture(
      find(win, (n) => n.kind === "checkbox"),
      'app-worker-client.test.ts:199: expected find(win, (n) => n.kind === "checkbox")',
    );
    const inputs = desktop.renderer.mounts[0].inputs;
    const operation = inputs.beginCheckOperation(box.id, "pointer");
    const sample = {
      pointerId: 1,
      pointerType: "mouse" as const,
      button: 0,
      buttons: 1,
      clientX: 2,
      clientY: 3,
      pressure: 0.5,
      width: 1,
      height: 1,
      tiltX: 0,
      tiltY: 0,
      twist: 0,
      primary: true,
      bounds: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 },
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    };
    inputs.check({
      type: "check-pointer",
      id: box.id,
      operation,
      phase: "down",
      inside: true,
      sample,
    });
    inputs.check({
      type: "check-pointer",
      id: box.id,
      operation,
      phase: "up",
      inside: true,
      sample: { ...sample, buttons: 0, pressure: 0 },
    });
    await until(() => desktop.writes.length === 1);
    expect(desktop.writes[0][0]).toBe(`${vfsAppDataFolder("startup")}/Tips`);
    expect(box.state.control.checked).toBe(true);

    // Close quits through the apps service on main.
    const close = requireFixture(
      find(win, (n) => n.kind === "button" && n.state.content.text === "Close"),
      'app-worker-client.test.ts:240: expected find(win, (n) => n.kind === "button" && n.state.content.text === "Close")',
    );
    desktop.renderer.emit(press(close.id));
    await until(() => desktop.quits.length === 1);
    expect(desktop.quits).toEqual(["tips"]);

    await requiredFixtureProperty(instance, "onQuit", "Missing test capability: onQuit").onQuit();
    expect(handle.stats.hops.length).toBeGreaterThan(0);
    expect(handle.stats.eventHops.length).toBeGreaterThanOrEqual(2);
    expect(handle.stats.notResponding).toBe(false);
    expect(deaths).toEqual([]);
  } finally {
    await handle.terminate();
    for (const win of desktop.windows.slice()) win.dispose();
  }
}, 60_000);

// The boot Startup alias targets `tips:startup`; dispatchUrl hands openUrl
// the URL and its parse ({ scheme, url: URL, rest }). A URL object cannot
// be structured-cloned, so a raw handoff killed the worker on every boot.
test("Tips opens from its startup URL with dispatchUrl's parsed params", async () => {
  const desktop = fakeDesktop("tips");
  const deaths: Error[] = [];
  const handle: AppWorkerHandle = spawnAppWorker({
    app: "tips",
    entry: TIPS_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: (id) => fixturePromise(() => void desktop.quits.push(id)),
      killApp: () => {},
      openApp: () => {
        return fixturePromise(() => {});
      },
      isAppWindowVisible: () => desktop.windows.some((w) => !w.isMinimized()),
    },
    onDeath: (error) => void deaths.push(error),
  });
  try {
    // The registry hands the module back only once the worker has created
    // its instance (app-runtime.ts spawnWorkerModule).
    await handle.ready;
    const instance = requiredFixtureProperty(
      handle.module,
      "create",
      "Missing fixture capability",
    ).create(desktop.context);
    const url = new URL("tips:startup");
    await requiredFixtureProperty(instance, "openUrl", "Missing fixture capability").openUrl(url, {
      scheme: "tips",
      url,
      rest: "startup",
    });
    expect(desktop.log).toEqual(["mounted", "show"]);
    expect(deaths).toEqual([]);
    await requiredFixtureProperty(instance, "onQuit", "Missing fixture capability").onQuit();
  } finally {
    await handle.terminate();
    for (const win of desktop.windows.slice()) win.dispose();
  }
}, 60_000);

test("a slow await is not a stall; a spinning timer after its ack is, and the worker can be ended", async () => {
  const desktop = fakeDesktop("fixture");
  const stalls: string[] = [];
  let control: { quit(): void; wait(): void } | null = null;
  const handle = spawnAppWorker({
    app: "fixture",
    entry: FIXTURE_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => {
        return fixturePromise(() => {});
      },
      killApp: () => void stalls.push("killed"),
      openApp: () => {
        return fixturePromise(() => {});
      },
      isAppWindowVisible: () => false,
    },
    onDeath: () => {},
    // An order of magnitude above a descheduled worker's jitter on the
    // shared CI host: the control must never be flagged by load alone.
    budgetMs: 600,
    onNotResponding: (c) => {
      control = c;
      stalls.push("not-responding");
    },
    onResponding: () => void stalls.push("responding"),
  });
  try {
    const instance = requiredFixtureProperty(
      handle.module,
      "create",
      "Missing test capability: create",
    ).create(desktop.context) as unknown as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    await instance.show();
    // Control: a handler that awaits three budgets is never flagged.
    expect(await instance.slow(2000)).toBe("done");
    expect(stalls).toEqual([]);
    // A timer that spins after its request was acknowledged is flagged.
    expect(await instance.later()).toBe("scheduled");
    await until(() => stalls.includes("not-responding"));
    expect(handle.stats.notResponding).toBe(true);
    // Wait keeps its Quit App: the prompt is offered again a budget later.
    const currentControl = () => control;
    requireFixture(currentControl(), "app-worker-client.test.ts:295: expected control").wait();
    await until(() => stalls.filter((s) => s === "not-responding").length >= 2);
    expect(handle.stats.stalls).toBe(1);
    requireFixture(currentControl(), "app-worker-client.test.ts:298: expected control").quit();
    expect(stalls).toEqual(["not-responding", "not-responding", "killed"]);
    const ended = Promise.race([
      handle.terminate().then(() => "ended"),
      new Promise((resolve) =>
        setTimeout(() => {
          resolve("stuck");
        }, 10_000),
      ),
    ]);
    expect(await ended).toBe("ended");
    expect(handle.alive).toBe(false);
  } finally {
    await handle.terminate();
  }
}, 60_000);

test("the instance is ready with its published methods; its reads keep their types; the rest fails by name", async () => {
  const desktop = fakeDesktop("fixture");
  const handle = spawnAppWorker({
    app: "fixture",
    entry: FIXTURE_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => {
        return fixturePromise(() => {});
      },
      killApp: () => {},
      openApp: () => {
        return fixturePromise(() => {});
      },
      isAppWindowVisible: () => false,
    },
    onDeath: () => {},
  });
  try {
    await handle.ready;
    const instance = requiredFixtureProperty(
      handle.module,
      "create",
      "Missing test capability: create",
    ).create(desktop.context) as unknown as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    expect(typeof instance.visibility).toBe("function");
    expect(typeof instance.armLateKill).toBe("function");
    await instance.show();
    expect(desktop.windows).toHaveLength(1);
    expect(await instance.visibility()).toEqual({
      visibleType: "boolean",
      visible: true,
      windows: 1,
    });
    // Awaited by hand: Bun's `expect(promise).rejects` stops pumping Worker
    // messages while it waits, so a rejection that arrives by message hangs.
    const refusal = (run: Promise<unknown>) =>
      run.then(
        () => "resolved",
        (error: unknown) => {
          if (!(error instanceof Error)) throw error;
          return error.message;
        },
      );
    expect(await refusal(instance.unsupportedRuntime())).toContain(
      "apps.listRunningProcesses is not available in an app worker",
    );
    expect(await instance.catalog()).toEqual([]);
    // lifecycle.onSuspend is now bridged across main ↔ worker (#2703 Stage 6b-1).
    expect(await refusal(instance.suspend())).toBe("resolved");
    // The system bus is now bridged across main ↔ worker (#2703 Stage 3b).
    expect(await refusal(instance.bus())).toBe("resolved");
  } finally {
    await handle.terminate();
    for (const win of desktop.windows.slice()) win.dispose();
  }
}, 60_000);

test("a worker knows the desktop's web address, for the site's own feed and the links it makes", async () => {
  const release = bindPortableLinkBase("https://desktop.test/");
  const desktop = fakeDesktop("fixture");
  const handle = spawnAppWorker({
    app: "fixture",
    entry: FIXTURE_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => fixturePromise(() => {}),
      killApp: () => {},
      openApp: () => fixturePromise(() => {}),
      isAppWindowVisible: () => false,
    },
    onDeath: () => {},
  });
  try {
    await handle.ready;
    const instance = requiredFixtureProperty(
      handle.module,
      "create",
      "Missing fixture capability",
    ).create(desktop.context) as unknown as {
      linkTo(url: string): Promise<string>;
    };
    expect(await instance.linkTo("help:start")).toBe("https://desktop.test/#link=help%3Astart");
  } finally {
    await handle.terminate();
    release();
  }
}, 60_000);

test("a SplitView in a worker window keeps its state in the page's storage, under its own keys", async () => {
  const values = new Map<string, string>([["yore-splitter.fixture.split", "240"]]);
  const releaseStorage = bindTestStorage(values);
  const desktop = fakeDesktop("fixture");
  const handle = spawnAppWorker({
    app: "fixture",
    entry: FIXTURE_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => {
        return fixturePromise(() => {});
      },
      killApp: () => {},
      openApp: () => {
        return fixturePromise(() => {});
      },
      isAppWindowVisible: () => false,
    },
    onDeath: () => {},
  });
  try {
    await handle.ready;
    const instance = requiredFixtureProperty(
      handle.module,
      "create",
      "Missing test capability: create",
    ).create(desktop.context) as unknown as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    // Restored from the storage the worker was started with.
    expect(await instance.split()).toEqual({ position: 240, shownB: true });
    // A change is written to the worker's map and mirrored to the page's.
    await instance.hideSplitDetail();
    await until(() => values.get("yore-splitter.fixture.split.showB") === "0");
  } finally {
    await handle.terminate();
    for (const win of desktop.windows.slice()) win.dispose();
    releaseStorage();
  }
}, 60_000);

test("a failing entry rejects the handshake", async () => {
  const desktop = fakeDesktop("broken");
  const handle = spawnAppWorker({
    app: "broken",
    entry: new URL("./no-such-entry.ts", import.meta.url).href,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => {
        return fixturePromise(() => {});
      },
      killApp: () => {},
      openApp: () => {
        return fixturePromise(() => {});
      },
      isAppWindowVisible: () => false,
    },
    onDeath: () => {},
  });
  try {
    const outcome = await handle.ready.then(
      () => "ready",
      (error: unknown) => {
        if (!(error instanceof Error)) throw error;
        return `failed: ${error.message}`;
      },
    );
    expect(outcome).toStartWith("failed:");
  } finally {
    await handle.terminate();
  }
}, 60_000);

test("mailbox drain ownership ends on close, worker death, and HMR retirement", async () => {
  const originalIsolation = Object.getOwnPropertyDescriptor(globalThis, "crossOriginIsolated");
  Object.defineProperty(globalThis, "crossOriginIsolated", { configurable: true, value: true });
  try {
    for (const ending of ["close", "death", "handoff"] as const) {
      const desktop = fakeDesktop(`fixture-mailbox-${ending}`, true);
      const deaths: Error[] = [];
      const handle = spawnAppWorker({
        app: `fixture-mailbox-${ending}`,
        entry: FIXTURE_ENTRY,
        frameMailbox: true,
        context: desktop.context,
        current: () => true,
        apps: {
          quitApp: () => {
            return fixturePromise(() => {});
          },
          killApp: () => {},
          openApp: () => {
            return fixturePromise(() => {});
          },
          isAppWindowVisible: () => false,
        },
        onDeath: (error) => void deaths.push(error),
      });
      try {
        const instance = requiredFixtureProperty(
          handle.module,
          "create",
          "Missing test capability: create",
        ).create(desktop.context) as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;
        await instance.show();
        const win = desktop.windows[0];
        const id = windowFrameNode(win).id;
        expect(handle.stats.frameMailboxEnabled).toBe(true);
        expect(() => ownFrameEndPatchDrain(id, () => false)).toThrow(
          "Window patch drain already has an owner",
        );
        if (ending === "close") win.dispose();
        else if (ending === "handoff") handle.retireForHandoff(win);
        else {
          await instance.crash();
          await until(() => !handle.alive);
          expect(deaths.length).toBe(1);
        }
        const release = ownFrameEndPatchDrain(id, () => false);
        release();
        const held = holdWindowPresentation(id, performance.now() + 100);
        expect(drainHeldWindowPatch(id)).toBe(false);
        held();
      } finally {
        await handle.terminate();
        for (const win of desktop.windows.slice()) win.dispose();
      }
    }
  } finally {
    if (originalIsolation)
      Object.defineProperty(globalThis, "crossOriginIsolated", originalIsolation);
    else Reflect.deleteProperty(globalThis, "crossOriginIsolated");
  }
}, 60_000);

for (const failQuit of [false, true])
  test(`an app worker retires all five nested editor transports (quit failure: ${String(failQuit)})`, async () => {
    const desktop = fakeDesktop("fixture-editors");
    const handle = spawnAppWorker({
      app: "fixture-editors",
      entry: new URL("./editor-app.fixture.ts", import.meta.url).href,
      context: desktop.context,
      current: () => true,
      apps: {
        quitApp: () => {
          return fixturePromise(() => {});
        },
        killApp: () => {},
        openApp: () => {
          return fixturePromise(() => {});
        },
        isAppWindowVisible: () => false,
      },
      onDeath: () => {},
    });
    try {
      await handle.ready;
      const instance = requiredFixtureProperty(
        handle.module,
        "create",
        "Missing fixture capability",
      ).create(desktop.context);
      expect(await fixtureMethod(instance, "editorHostsBound")()).toBe(true);
      expect(await fixtureMethod(instance, "edit")()).toMatchObject({
        movement: [{ anchor: 1, focus: 1 }],
        edits: 1,
        matches: 2,
        ranges: 2,
        text: "hello\n",
      });
      if (failQuit) await fixtureMethod(instance, "throwOnQuit")();
      await requiredFixtureProperty(instance, "onQuit", "Missing fixture capability").onQuit();
      expect(await fixtureMethod(instance, "editorHostsBound")()).toBe(false);
    } finally {
      await handle.terminate();
    }
  }, 60_000);

test("app quit drains accepted file sniffing before retiring its real nested worker", async () => {
  const desktop = fakeDesktop("fixture-magic");
  const handle = spawnAppWorker({
    app: "fixture-magic",
    entry: new URL("./magic-app.fixture.ts", import.meta.url).href,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => {
        return fixturePromise(() => {});
      },
      killApp: () => {},
      openApp: () => {
        return fixturePromise(() => {});
      },
      isAppWindowVisible: () => false,
    },
    onDeath: () => {},
  });
  try {
    await handle.ready;
    const instance = requiredFixtureProperty(
      handle.module,
      "create",
      "Missing fixture capability",
    ).create(desktop.context);
    expect(await fixtureMethod(instance, "magicBound")()).toBe(true);
    await fixtureMethod(instance, "queueSniffs")();
    await requiredFixtureProperty(instance, "onQuit", "Missing fixture capability").onQuit();
    expect(await fixtureMethod(instance, "results")()).toEqual(
      Array.from({ length: 70 }, () => ({
        kind: "doc",
        mime: "text/plain",
        description: "ASCII text",
      })),
    );
    expect(await fixtureMethod(instance, "magicBound")()).toBe(false);
    expect(await fixtureMethod(instance, "originalBytes")()).toBe(
      "A file sniffed inside an app worker.\n",
    );
  } finally {
    await handle.terminate();
  }
}, 60_000);

test("app quit awaits both real nested synthesis workers without binding an audio fallback", async () => {
  const desktop = fakeDesktop("fixture-synthesis");
  const handle = spawnAppWorker({
    app: "fixture-synthesis",
    entry: new URL("./synthesis-app.fixture.ts", import.meta.url).href,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => {
        return fixturePromise(() => {});
      },
      killApp: () => {},
      openApp: () => {
        return fixturePromise(() => {});
      },
      isAppWindowVisible: () => false,
    },
    onDeath: () => {},
  });
  try {
    await handle.ready;
    const instance = requiredFixtureProperty(
      handle.module,
      "create",
      "Missing fixture capability",
    ).create(desktop.context);
    expect(await fixtureMethod(instance, "synthesisBound")()).toBe(true);
    expect(await fixtureMethod(instance, "audioRefusal")()).toBe("Speech audio host is not bound");
    expect(await fixtureMethod(instance, "render")()).toEqual({
      rates: [22050, 22050],
      nonSilent: true,
      energies: [1, 1],
      distinct: true,
    });
    await requiredFixtureProperty(instance, "onQuit", "Missing fixture capability").onQuit();
    expect(await fixtureMethod(instance, "synthesisBound")()).toBe(false);
    expect(await fixtureMethod(instance, "retired")()).toBe(true);
  } finally {
    await handle.terminate();
  }
}, 60_000);

for (const failQuit of [false, true])
  test(`app icon compression is real and released after quit (failure: ${String(failQuit)})`, async () => {
    const desktop = fakeDesktop("fixture-icons");
    const handle = spawnAppWorker({
      app: "fixture-icons",
      entry: new URL("./icon-app.fixture.ts", import.meta.url).href,
      context: desktop.context,
      current: () => true,
      apps: {
        quitApp: () => {
          return fixturePromise(() => {});
        },
        killApp: () => {},
        openApp: () => {
          return fixturePromise(() => {});
        },
        isAppWindowVisible: () => false,
      },
      onDeath: () => {},
    });
    try {
      await handle.ready;
      const instance = requiredFixtureProperty(
        handle.module,
        "create",
        "Missing fixture capability",
      ).create(desktop.context);
      expect(await fixtureMethod(instance, "compressionBound")()).toBe(true);
      const url = await fixtureMethod(instance, "icon")();
      if (typeof url !== "string") throw new Error("Expected encoded app icon");
      const decoded = PNG.sync.read(
        Buffer.from(
          requiredFixtureValue(
            url.split(",")[1],
            "Expected fixture value in app-worker-client.test.ts",
          ),
          "base64",
        ),
      );
      expect([decoded.width, decoded.height]).toEqual([2, 1]);
      expect(decoded.data).toEqual(Buffer.from([219, 67, 33, 127, 0, 255, 0, 255]));
      if (failQuit) await fixtureMethod(instance, "throwOnQuit")();
      await requiredFixtureProperty(instance, "onQuit", "Missing fixture capability").onQuit();
      expect(await fixtureMethod(instance, "compressionBound")()).toBe(false);
    } finally {
      await handle.terminate();
    }
  }, 60000);

test("app workers create real nested ZIP exports and release the owned service on quit", async () => {
  const desktop = fakeDesktop("fixture-zip");
  const handle = spawnAppWorker({
    app: "fixture-zip",
    entry: new URL("./zip-app.fixture.ts", import.meta.url).href,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => {
        return fixturePromise(() => {});
      },
      killApp: () => {},
      openApp: () => {
        return fixturePromise(() => {});
      },
      isAppWindowVisible: () => false,
    },
    onDeath: () => {},
  });
  try {
    await handle.ready;
    const instance = requiredFixtureProperty(
      handle.module,
      "create",
      "Missing fixture capability",
    ).create(desktop.context);
    expect(await fixtureMethod(instance, "zipBound")()).toBe(true);
    const encoded = await fixtureMethod(instance, "zip")();
    if (typeof encoded !== "string") throw new Error("Expected a ZIP archive");
    const { encodeTransferZip } = await import("../../../files/internal/transfer-zip-encode.ts");
    const expected = await encodeTransferZip([
      { name: "é.bin", mime: "application/octet-stream", bytes: new Uint8Array([0, 255, 128, 3]) },
      { name: "空", children: [] },
    ]);
    expect(Buffer.from(encoded, "base64")).toEqual(Buffer.from(expected.bytes));
    expect(await fixtureMethod(instance, "original")()).toEqual([0, 255, 128, 3]);
    await requiredFixtureProperty(instance, "onQuit", "Missing fixture capability").onQuit();
    expect(await fixtureMethod(instance, "zipBound")()).toBe(false);
  } finally {
    await handle.terminate();
  }
}, 60000);

function controlledAppWorker(
  settings: {
    aborted?: unknown;
    subscriptionFailure?: unknown;
    synchronousFailure?: unknown;
    postFailure?: unknown;
    removalFailure?: unknown;
    budgetMs?: number;
    onDeath?: () => void;
  } = {},
) {
  const controller = new AbortController();
  if ("aborted" in settings) controller.abort(settings.aborted);
  const posts: MainMessage[] = [];
  let postEffect: (value: MainMessage) => void = () => {};
  const transfers: Array<readonly ArrayBuffer[] | undefined> = [];
  let message: (value: WorkerMessage) => void = () => {};
  let error: (value: unknown) => void = () => {};
  let closed!: () => void;
  let closeFailed!: (failure: unknown) => void;
  const close = new Promise<void>((resolve, reject) => {
    closed = resolve;
    closeFailed = reject;
  });
  let disposals = 0;
  let removed = 0;
  const owned: OwnedHostWorker<MainMessage, WorkerMessage> = {
    signal: controller.signal,
    worker: {
      postMessage(value, transfer) {
        if ("postFailure" in settings) throw settings.postFailure;
        posts.push(value);
        transfers.push(transfer);
        postEffect(value);
      },
      onMessage(listener) {
        message = listener;
        return () => {
          removed++;
          if ("removalFailure" in settings) throw settings.removalFailure;
        };
      },
      onError(listener) {
        if ("subscriptionFailure" in settings) throw settings.subscriptionFailure;
        error = listener;
        if ("synchronousFailure" in settings) listener(settings.synchronousFailure);
        return () => {
          removed++;
        };
      },
      onExit: () => () => {},
      terminate: () => close,
    },
    dispose() {
      disposals++;
      controller.abort(new Error("disposed"));
      return close;
    },
  };
  const desktop = fakeDesktop("owned-app");
  const deaths: Error[] = [];
  const handle = spawnAppWorker(
    {
      app: "owned-app",
      entry: FIXTURE_ENTRY,
      context: desktop.context,
      current: () => true,
      apps: {
        quitApp: () => {
          return fixturePromise(() => {});
        },
        killApp() {},
        openApp: () => {
          return fixturePromise(() => {});
        },
        isAppWindowVisible: () => false,
      },
      budgetMs: settings.budgetMs,
      onNotResponding: () => {},
      onDeath: (failure) => {
        deaths.push(failure);
        settings.onDeath?.();
      },
    },
    () => owned,
  );
  return {
    setPostEffect: (effect: (value: MainMessage) => void) => {
      postEffect = effect;
    },
    handle,
    desktop,
    deaths,
    posts,
    transfers,
    get disposals() {
      return disposals;
    },
    get removed() {
      return removed;
    },
    message: (value: WorkerMessage) => {
      message(value);
    },
    error: (value: unknown) => {
      error(value);
    },
    abort: (reason: unknown) => {
      controller.abort(reason);
    },
    closed,
    closeFailed,
  };
}

test("app termination rejects pending create and shares the exact thread-exit barrier", async () => {
  const host = controlledAppWorker();
  const closing = host.handle.terminate();
  expect(host.handle.terminate()).toBe(closing);
  await rejects(host.handle.ready, /was terminated/);
  let ended = false;
  void closing.then(() => {
    ended = true;
  });
  await Promise.resolve();
  expect(host.disposals).toBe(1);
  expect(host.removed).toBe(2);
  expect(ended).toBe(false);
  host.message({ kind: "created", seq: 1, to: 1, methods: [] });
  host.error(new Error("late error"));
  expect(host.handle.stats.messagesIn).toBe(0);
  expect(host.deaths).toEqual([]);
  host.closed();
  await closing;
  expect(ended).toBe(true);
});

for (const failureMode of ["error", "abort"] as const) {
  test(`app ${failureMode} rejects RPC with original reason and awaits retirement after death`, async () => {
    const host = controlledAppWorker();
    host.message({ kind: "created", seq: 1, to: 1, methods: [] });
    await host.handle.ready;
    const instance = requiredFixtureProperty(
      host.handle.module,
      "create",
      "Missing fixture capability",
    ).create(host.desktop.context);
    const shown = requiredFixtureProperty(instance, "show", "Missing fixture capability").show();
    await Promise.resolve();
    const reason = { kind: "host failure" };
    host[failureMode](reason);
    await rejects(shown, (failure: unknown) => {
      expect(failure).toBe(reason);
      return true;
    });
    expect(host.deaths[0]?.cause).toBe(reason);
    const closing = host.handle.terminate();
    expect(host.handle.terminate()).toBe(closing);
    let ended = false;
    void closing.then(() => {
      ended = true;
    });
    await Promise.resolve();
    expect(host.disposals).toBe(1);
    expect(ended).toBe(false);
    host.message({ kind: "reply", seq: 2, to: 2, result: "late" });
    expect(host.handle.stats.messagesIn).toBe(1);
    host.closed();
    await closing;
  });
}

for (const failureMode of [
  "aborted",
  "subscriptionFailure",
  "synchronousFailure",
  "postFailure",
] as const) {
  test(`app ${failureMode} during setup rejects ready and retires without initialization races`, async () => {
    const reason = new Error(failureMode);
    const host = controlledAppWorker({ [failureMode]: reason });
    // Registry consumers assign the returned handle before onDeath can run.
    expect(host.deaths).toEqual([]);
    await rejects(host.handle.ready, (failure: unknown) => {
      expect(failure).toBe(reason);
      return true;
    });
    expect(host.posts).toEqual([]);
    expect(host.deaths).toEqual([reason]);
    const closing = host.handle.terminate();
    await Promise.resolve();
    expect(host.disposals).toBe(1);
    expect(host.removed).toBe(
      failureMode === "aborted" ? 0 : failureMode === "subscriptionFailure" ? 1 : 2,
    );
    host.closed();
    await closing;
  });
}

test("app retirement preserves operation and cleanup failures without an unhandled rejection", async () => {
  const unsubscribe = new Error("listener cleanup failed");
  const host = controlledAppWorker({ removalFailure: unsubscribe });
  const operation = new Error("worker crash");
  const disposal = new Error("thread close failed");
  host.error(operation);
  await rejects(host.handle.ready, (failure: unknown) => {
    expect(failure).toBe(operation);
    return true;
  });
  const closing = host.handle.terminate();
  host.closeFailed(disposal);
  const result = await closing.catch((failure: unknown) => failure);
  expect(result).toBeInstanceOf(AggregateError);
  if (!(result instanceof AggregateError)) throw new Error("missing retirement aggregate");
  expect(result.errors).toEqual([operation, unsubscribe, disposal]);
  expect(host.removed).toBe(2);
  expect(host.disposals).toBe(1);
  expect(host.handle.terminate()).toBe(closing);
});

// dispatchUrl and the file openers ask `typeof mod.openUrl === "function"`
// to choose between handing the app the URL and just launching it. A worker
// app's proxy must answer as its real instance would (#2906: Help has no
// openUrl, so a help: link failed with "app instance has no openUrl").
test("the proxy offers openUrl and openFile only when the worker's instance has them", async () => {
  const without = controlledAppWorker();
  without.message({ kind: "created", seq: 1, to: 1, methods: ["show", "hide"] });
  await without.handle.ready;
  const bare = requiredFixtureProperty(
    without.handle.module,
    "create",
    "Missing fixture capability",
  ).create(without.desktop.context);
  expect("openUrl" in bare).toBe(false);
  expect("openFile" in bare).toBe(false);
  const closingBare = without.handle.terminate();
  without.closed();
  await closingBare;

  const withBoth = controlledAppWorker();
  withBoth.message({ kind: "created", seq: 1, to: 1, methods: ["show", "openUrl", "openFile"] });
  await withBoth.handle.ready;
  const full = requiredFixtureProperty(
    withBoth.handle.module,
    "create",
    "Missing fixture capability",
  ).create(withBoth.desktop.context);
  expect(typeof full.openUrl).toBe("function");
  expect(typeof full.openFile).toBe("function");
  // openUrl still crosses a URL as its href.
  const opening = full.openUrl?.(new URL("help://welcome"), { scheme: "help" });
  void Promise.resolve(opening).catch(() => undefined);
  await Promise.resolve();
  await Promise.resolve();
  const request = withBoth.posts.find((message) => message.kind === "rpc");
  expect(request?.kind === "rpc" && request.method).toBe("openUrl");
  expect(request?.kind === "rpc" && request.args[0]).toEqual({ __yoreUrl: "help://welcome" });
  const closingFull = withBoth.handle.terminate();
  withBoth.closed();
  await closingFull;
});

test("app onQuit finishes its ordered RPC before explicit worker retirement", async () => {
  const host = controlledAppWorker();
  host.message({ kind: "created", seq: 1, to: 1, methods: [] });
  await host.handle.ready;
  const instance = requiredFixtureProperty(
    host.handle.module,
    "create",
    "Missing fixture capability",
  ).create(host.desktop.context);
  const quit = requiredFixtureProperty(instance, "onQuit", "Missing fixture capability").onQuit();
  await Promise.resolve();
  const request = host.posts.find((message) => message.kind === "rpc");
  expect(request?.kind).toBe("rpc");
  if (!request) throw new Error("missing quit RPC");
  expect(request.method).toBe("onQuit");
  expect(host.disposals).toBe(0);
  expect(host.transfers).toEqual(host.posts.map(() => undefined));
  host.message({ kind: "reply", seq: 2, to: request.seq, result: null });
  await quit;
  expect(host.disposals).toBe(0);
  const closing = host.handle.terminate();
  host.closed();
  await closing;
});

test("app onQuit ends its budget timer once the worker answers", async () => {
  const budgetMs = 60_000;
  const started = new Set<unknown>();
  const cleared = new Set<unknown>();
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    const id = realSet(fn, ms);
    if (ms === budgetMs) started.add(id);
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: Parameters<typeof clearTimeout>[0]) => {
    cleared.add(id);
    realClear(id);
  }) as typeof clearTimeout;
  try {
    const host = controlledAppWorker({ budgetMs });
    host.message({ kind: "created", seq: 1, to: 1, methods: [] });
    await host.handle.ready;
    const instance = requiredFixtureProperty(
      host.handle.module,
      "create",
      "Missing fixture capability",
    ).create(host.desktop.context);
    const quit = requiredFixtureProperty(instance, "onQuit", "Missing fixture capability").onQuit();
    await Promise.resolve();
    const request = host.posts.find((message) => message.kind === "rpc");
    if (!request) throw new Error("missing quit RPC");
    host.message({ kind: "reply", seq: 2, to: request.seq, result: null });
    await quit;
    expect(started.size).toBe(1);
    expect([...started].every((id) => cleared.has(id))).toBe(true);
    const closing = host.handle.terminate();
    host.closed();
    await closing;
  } finally {
    globalThis.setTimeout = realSet;
    globalThis.clearTimeout = realClear;
  }
});

test("app sync rect replies retain the same shared buffer without transferring it", async () => {
  const host = controlledAppWorker();
  const buffer = createSyncRectRead();
  host.message({
    kind: "command",
    seq: 1,
    window: 999,
    command: { type: "measure", id: "missing" },
    sync: buffer,
  });
  expect(waitForSyncRectRead(buffer)).toEqual({ type: "none" });
  expect(buffer.byteLength).toBe(56);
  expect(host.posts.map((message) => message.kind)).toEqual(["init"]);
  expect(host.transfers).toEqual([undefined]);
  const closing = host.handle.terminate();
  host.closed();
  await closing;
});

test("app explicit retirement retains a disposal failure as the original value", async () => {
  const host = controlledAppWorker();
  const closing = host.handle.terminate();
  const failure = { kind: "close failed" };
  host.closeFailed(failure);
  await rejects(closing, (failure: unknown) => {
    expect(failure).toBe(failure);
    return true;
  });
  expect(host.handle.terminate()).toBe(closing);
});

for (const mode of ["reply", "abort", "throw"] as const) {
  test(`app RPC registers before a synchronous host ${mode} during post`, async () => {
    const host = controlledAppWorker();
    host.message({ kind: "created", seq: 1, to: 1, methods: [] });
    await host.handle.ready;
    const reason = new Error(mode);
    host.setPostEffect((message) => {
      if (message.kind !== "rpc") return;
      if (mode === "reply") host.message({ kind: "reply", seq: 2, to: message.seq, result: 42 });
      else if (mode === "abort") host.abort(reason);
      else throw reason;
    });
    const result = requiredFixtureProperty(
      requiredFixtureProperty(host.handle.module, "create", "Missing fixture capability").create(
        host.desktop.context,
      ),
      "show",
      "Missing fixture capability",
    ).show();
    if (mode === "reply") expect(await result).toBe(42);
    else
      await rejects(result, (failure: unknown) => {
        expect(failure).toBe(reason);
        return true;
      });
    expect(host.deaths.length).toBe(mode === "reply" ? 0 : 1);
    const closing = host.handle.terminate();
    host.closed();
    await closing;
  });
}

test("app asynchronous service reply post failure retires without an unhandled rejection", async () => {
  const host = controlledAppWorker();
  host.message({ kind: "created", seq: 1, to: 1, methods: [] });
  await host.handle.ready;
  const failure = new Error("service reply transport failed");
  host.setPostEffect((message) => {
    if (message.kind === "reply") throw failure;
  });
  host.message({
    kind: "call",
    seq: 2,
    service: "apps",
    method: "isAppWindowVisible",
    args: ["owned-app"],
  });
  await Promise.resolve();
  expect(host.deaths).toEqual([failure]);
  const closing = host.handle.terminate();
  host.closed();
  await closing;
});

test("setup failure reports death after the caller owns its returned handle, exactly once", async () => {
  const reason = new Error("already closed");
  let callbacks = 0;
  const host = controlledAppWorker({
    aborted: reason,
    onDeath: () => {
      expect(host.handle.alive).toBe(false);
      callbacks++;
    },
  });
  expect(host.handle.alive).toBe(false);
  expect(callbacks).toBe(0);
  // Explicit termination cannot cancel an already selected death notification.
  const closing = host.handle.terminate();
  await rejects(host.handle.ready, (failure: unknown) => {
    expect(failure).toBe(reason);
    return true;
  });
  await rejects(
    requiredFixtureProperty(
      requiredFixtureProperty(host.handle.module, "create", "Missing fixture capability").create(
        host.desktop.context,
      ),
      "show",
      "Missing fixture capability",
    ).show(),
    (failure: unknown) => {
      expect(failure).toBe(reason);
      return true;
    },
  );
  expect(callbacks).toBe(1);
  expect(host.disposals).toBe(1);
  host.closed();
  await closing;
  expect(callbacks).toBe(1);
});

for (const mode of ["pong", "abort"] as const) {
  test(`app watchdog handles synchronous ${mode} before post returns`, async () => {
    const host = controlledAppWorker({ budgetMs: 20 });
    host.message({ kind: "created", seq: 1, to: 1, methods: [] });
    await host.handle.ready;
    let incoming = 1;
    const reason = new Error("ping host abort");
    host.setPostEffect((message) => {
      if (message.kind !== "ping") return;
      if (mode === "pong") host.message({ kind: "pong", seq: ++incoming, to: message.seq });
      else host.abort(reason);
    });
    try {
      if (mode === "pong")
        await until(() => host.posts.filter((message) => message.kind === "ping").length >= 3);
      else {
        await until(() => !host.handle.alive);
        // The canceled stall timer must not flag an already dead owner.
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(host.deaths).toEqual([reason]);
      }
      expect(host.handle.stats.stalls).toBe(0);
      expect(host.handle.stats.notResponding).toBe(false);
    } finally {
      const closing = host.handle.terminate();
      host.closed();
      await closing;
    }
  });
}

test("synchronous input ack releases presentation and consumes its sent record once", async () => {
  const host = controlledAppWorker();
  host.message({ kind: "created", seq: 1, to: 1, methods: [] });
  await host.handle.ready;
  host.message({
    kind: "call",
    seq: 2,
    service: "windows",
    method: "mount",
    args: [{ app: "owned-app", title: "Owned window", singleton: true }, { hadOnClose: false }],
  });
  await until(() => host.posts.some((message) => message.kind === "reply" && message.to === 2));
  const win = requiredFixtureValue(
    host.desktop.windows[0],
    "Expected fixture value in app-worker-client.test.ts",
  );
  const frame = windowFrameNode(win);
  let handled = 0;
  host.setPostEffect((message) => {
    if (message.kind !== "window-key") return;
    handled = message.seq;
    expect(windowPresentationHeld(frame.id)).toBe(true);
    host.message({ kind: "ack", seq: 3, handled, ran: [0, 0] });
    expect(windowPresentationHeld(frame.id)).toBe(false);
  });
  try {
    frame._windowKeyHandler()?.({
      key: "x",
      code: "KeyX",
      ctrl: false,
      meta: false,
      alt: false,
      shift: false,
      inText: false,
    });
    expect(handled).toBeGreaterThan(0);
    expect(windowPresentationHeld(frame.id)).toBe(false);
    expect(host.handle.stats.eventHops).toHaveLength(1);
    // A second ack with a fresh incoming sequence cannot find a retained send.
    host.message({ kind: "ack", seq: 4, handled, ran: [0, 0] });
    expect(host.handle.stats.eventHops).toHaveLength(1);
  } finally {
    const closing = host.handle.terminate();
    host.closed();
    await closing;
    win.dispose();
  }
});

for (const failQuit of [false, true])
  test(`app owns its real audio asset reader through quit (failure: ${String(failQuit)})`, async () => {
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        return Response.json({
          method: request.method,
          header: request.headers.get("x-audio"),
          body: await request.text(),
        });
      },
    });
    const desktop = fakeDesktop("fixture-audio-assets");
    const handle = spawnAppWorker({
      app: "fixture-audio-assets",
      entry: new URL("./audio-assets-app.fixture.ts", import.meta.url).href,
      context: desktop.context,
      current: () => true,
      apps: {
        quitApp: () => {
          return fixturePromise(() => {});
        },
        killApp() {},
        openApp: () => {
          return fixturePromise(() => {});
        },
        isAppWindowVisible: () => false,
      },
      onDeath: () => {},
    });
    try {
      await handle.ready;
      const instance = requiredFixtureProperty(
        handle.module,
        "create",
        "Missing fixture capability",
      ).create(desktop.context);
      expect(await fixtureMethod(instance, "bytes")()).toEqual([0, 128, 255]);
      expect(await fixtureMethod(instance, "request")(server.url.href)).toEqual({
        method: "POST",
        header: "worker",
        body: "worker audio body",
      });
      if (failQuit) await fixtureMethod(instance, "throwOnQuit")();
      await requiredFixtureProperty(instance, "onQuit", "Missing fixture capability").onQuit();
      expect(await fixtureMethod(instance, "refusal")()).toBe("unavailable: audio asset reader");
    } finally {
      await handle.terminate();
      await server.stop(true);
    }
  });

test("an isolated app worker reaches other apps through typed clients while loadAppModule is refused", async () => {
  const desktop = fakeDesktop("fixture-tell");
  const told: Array<{ id: string; verb: string; args: unknown; opts: unknown }> = [];
  const handle = spawnAppWorker({
    app: "fixture-tell",
    entry: FIXTURE_ENTRY,
    context: desktop.context,
    current: () => true,
    apps: {
      quitApp: () => fixturePromise(() => {}),
      killApp() {},
      openApp: () => fixturePromise(() => {}),
      isAppWindowVisible: () => false,
      tellApp: (id, verb, args, opts) => {
        told.push({ id, verb, args, opts });
        return fixturePromise(() => null);
      },
    },
    onDeath: () => {},
  });
  try {
    await handle.ready;
    const instance = requiredFixtureProperty(
      handle.module,
      "create",
      "Missing fixture capability",
    ).create(desktop.context);
    await fixtureMethod(instance, "tellMail")();
    expect(told).toEqual([
      {
        id: "mail",
        verb: "compose",
        args: { to: "alice", subject: "From worker" },
        opts: undefined,
      },
    ]);
    const directError = await Promise.resolve(fixtureMethod(instance, "directLoad")()).then(
      () => "resolved",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    expect(directError).toContain("apps.loadAppModule is not available in an app worker");
  } finally {
    await handle.terminate();
    for (const win of desktop.windows.slice()) win.dispose();
  }
}, 60_000);
