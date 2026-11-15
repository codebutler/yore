import { requiredProperty as requiredFixtureProperty } from "../../../../std/testing/required.ts";
import { required as requiredFixture } from "../../../../std/testing/required.ts";
import { fixturePromise } from "../../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../../std/testing/required.ts";
// The app-worker runtime end to end, in a real Bun Worker (#1973 § 11):
// Tips' own program in the worker, its window a ShadowTree under the
// RecordingRenderer on this side, its files and quitApp calls answered by
// fakes. Then the liveness probe against a fixture that spins.

import { expect, test } from "bun:test";
import type { WidgetEvent, WidgetId } from "../../../../platform/renderer/types.ts";
import { RecordingRenderer, type WidgetNode } from "../../../../gui/widget-kernel.ts";
import { Window, windowSystem } from "../../../../gui/internal/widgets/window.ts";
import { windowFrameNode } from "../../../../gui/internal/window-frame/frame-node.ts";
import {
  ownFrameEndPatchDrain,
  drainHeldWindowPatch,
  holdWindowPresentation,
  setFramePatchDrainCapable,
} from "../../../../platform/window-work.ts";
import type { AppFactoryContext, AppWindowContext } from "../app-registry-types.ts";
import type { WindowManifest } from "../../../windows/internal/window-mount-contract.ts";
import { spawnAppWorker, type AppWorkerHandle } from "./app-worker-client.ts";
import { setShortcutPlatform } from "../../../../gui/shortcuts.ts";
import { bindTestStorage } from "../../../../platform/storage-test-fixture.ts";

function isCallable(value: unknown): value is (...args: never[]) => unknown {
  return typeof value === "function";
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
      quitApp: async () => {},
      killApp: () => {},
      openApp: async () => {},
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
      list: (path: string) =>
        fixturePromise(() => (path === "/Home/Library/Startup" ? desktop.startupEntries : [])),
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
      openApp: async () => {},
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
    expect(desktop.writes[0][0]).toBe("/Home/Library/Startup/Tips");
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
      quitApp: async () => {},
      killApp: () => void stalls.push("killed"),
      openApp: async () => {},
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
      quitApp: async () => {},
      killApp: () => {},
      openApp: async () => {},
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
    expect(await refusal(instance.catalog())).toContain("catalog.list is not available");
    expect(await refusal(instance.suspend())).toContain("lifecycle.onSuspend is not available");
    expect(await refusal(instance.bus())).toContain("the system bus is not available");
  } finally {
    await handle.terminate();
    for (const win of desktop.windows.slice()) win.dispose();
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
      quitApp: async () => {},
      killApp: () => {},
      openApp: async () => {},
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
      quitApp: async () => {},
      killApp: () => {},
      openApp: async () => {},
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
          quitApp: async () => {},
          killApp: () => {},
          openApp: async () => {},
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
