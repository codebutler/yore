import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Box, Surface, signal } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { WidgetEvent } from "../../sdk/platform/renderer/types.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { applicationVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { resolveEntryGlyph, glyphFromName } from "../../sdk/system/icons/policy.ts";
import {
  createQuickLaunchInstance,
  createMobileQuickLaunchGridFor,
  type QuickLaunchDependencies,
} from "./quick-launch-instance.ts";

const directory = "/Home/Library/launcher";
const appPath = "/Apps/Accessories/Calc.app";
const modifiers = { alt: false, ctrl: false, meta: false, shift: false };
function nodes(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(nodes)];
}
async function settle(predicate: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200; i++) {
    if (await predicate()) return;
    await Bun.sleep(1);
  }
  expect(await predicate()).toBe(true);
}
async function fixture(overrides: Partial<QuickLaunchDependencies> = {}) {
  const host = recordingEnvironment(1024, false);
  const path = await mkdtemp(join(tmpdir(), "yore-quick-launch-"));
  const vfs = createNativeVfs({
    rootDirectory: path,
    catalog: {
      calc: { label: "Calc", kind: "app", category: "accessories", icon: "px-calculator" },
    },
  });
  await vfs.init();
  const roots: WidgetNode[] = [];
  const mount = host.environment.mount.bind(host.environment);
  host.environment.mount = (root, options) => {
    roots.push(root);
    return mount(root, options);
  };
  const calls: string[] = [];
  const errors: string[] = [];
  const dependencies: QuickLaunchDependencies = {
    desktopEnvironment: () => host.environment,
    vfs: applicationVfs(vfs),
    appsById: { calc: { label: "Calc" } },
    loadAppModule: () => fixturePromise(() => ({ show: () => calls.push("show") })),
    openApp: () => calls.push("openApp"),
    openEntry: (entry) => calls.push(`openEntry:${String(entry.path)}`),
    glyphForEntry: (entry) => resolveEntryGlyph(entry, null),
    glyphForApp: () => glyphFromName("px-calculator"),
    isMobile: () => false,
    isVertical: (edge) => edge === "left" || edge === "right",
    taskbarEdge: signal("bottom"),
    isNarrowViewport: () => false,
    onNarrowViewportChange: () => () => {},
    onError: (action) => errors.push(action),
    reportLaunchFailure: (app) => errors.push(`launch:${app.id}`),
    ...overrides,
  };
  const owner = createQuickLaunchInstance(dependencies);
  let view: Box;
  function open() {
    view = owner.createQuickLaunch(() => calls.push("closeMenu"));
    new Surface().child(view).open(host.environment);
    return view;
  }
  const findPin = (name: string) => nodes(view).find((node) => node.state.semantics.label === name);
  const pin = (name: string) =>
    requiredFixtureValue(findPin(name), `Quick Launch pin ${name} is ready`);
  function emit(event: WidgetEvent) {
    const root = requiredFixtureValue(
      roots.find((root) => nodes(root).some((node) => node.id === event.id)),
      "shell/taskbar/quick-launch-instance.test.ts requires roots.find((root) => nodes(root).some((node) => node.id === event.id))",
    );
    return host.renderer.emit(
      event,
      host.renderer.mounts.find((tree) => tree.root.id === root.id),
    );
  }
  function press(node: WidgetNode) {
    emit({
      type: "press",
      id: node.id,
      button: 0,
      clientX: 10,
      clientY: 10,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers,
    });
  }
  function context(node: WidgetNode) {
    emit({ type: "context-press", id: node.id, clientX: 10, clientY: 10, modifiers });
  }
  async function close() {
    try {
      owner.dispose();
    } finally {
      host.environment.dispose();
      await vfs.dispose();
      await rm(path, { recursive: true, force: true });
    }
  }
  return {
    ...host,
    owner,
    dependencies,
    vfs,
    roots,
    calls,
    errors,
    open,
    pin,
    findPin,
    press,
    context,
    emit,
    close,
  };
}

test("real VFS pins preserve aliases, duplicate names, ordinals and user removal across owners", async () => {
  const f = await fixture();
  try {
    await f.owner.pinToQuickLaunch({ name: "Calc.app", target: appPath, icon: "px-calculator" });
    await f.owner.pinToQuickLaunch({ name: "Calc.app", target: appPath });
    expect(
      (await f.vfs.list(directory))
        .map((entry) => requiredFixtureValue(entry.name, "VFS pin entries have names"))
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    ).toEqual(["Calc", "Calc 2"]);
    expect(await f.owner.isPinned(appPath)).toBe(true);
    expect([`${directory}/Calc`, `${directory}/Calc 2`]).toContain(
      await f.owner.findPinByTarget(appPath),
    );
    expect((await f.vfs.stat(`${directory}/Calc`))?.ordinal).toBe(100);
    expect((await f.vfs.stat(`${directory}/Calc 2`))?.ordinal).toBe(200);
    await f.vfs.mkAlias("/Home/Desktop/Calculator", appPath);
    await f.owner.pinToQuickLaunch({ name: "Linked", target: "/Home/Desktop/Calculator" });
    await f.owner.unpinFromQuickLaunch(`${directory}/Calc`);
    await f.owner.unpinFromQuickLaunch(`${directory}/Calc 2`);
    expect(await f.owner.findPinByTarget(appPath)).toBe(`${directory}/Linked`);
    f.owner.dispose();
    const next = createQuickLaunchInstance(f.dependencies);
    expect(await next.isPinned(appPath)).toBe(true);
    await next.unpinFromQuickLaunch(`${directory}/Linked`);
    expect(await next.isPinned(appPath)).toBe(false);
    next.dispose();
    expect(await f.vfs.list(directory)).toEqual([]);
  } finally {
    await f.close();
  }
});

test("actual pin clicks show apps while context Open uses openApp, and non-app pins use the opener", async () => {
  const f = await fixture();
  try {
    await f.owner.pinToQuickLaunch({ name: "Calc", target: appPath });
    await f.owner.pinToQuickLaunch({ name: "Home", target: "/Home" });
    f.open();
    await settle(() => !!f.findPin("Calc") && !!f.findPin("Home"));
    f.press(f.pin("Calc"));
    await settle(() => f.calls.includes("show"));
    expect(f.calls).toEqual(["closeMenu", "show"]);
    f.context(f.pin("Calc"));
    await settle(() => f.roots.length === 2);
    const open = requiredFixtureValue(
      nodes(f.roots[1]).find((node) => node.state.content.text === "Open"),
      'actual pin clicks show apps while context Open uses openApp, and non-app pins use the opener requires nodes(f.roots[1]).find((node) => node.state.content.text === "Open")',
    );
    expect(open).toBeDefined();
    f.emit({
      type: "pointer",
      id: open.id,
      phase: "down",
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 1,
      clientX: 10,
      clientY: 10,
      movementX: 0,
      movementY: 0,
      pressure: 0,
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers,
    });
    await settle(() => f.calls.includes("openApp"));
    f.press(f.pin("Home"));
    await settle(() => f.calls.includes("openEntry:/Home"));
    expect(f.errors).toEqual([]);
  } finally {
    await f.close();
  }
});

test("actual reorder gesture persists original ordinal policy including dense-key renumbering", async () => {
  const f = await fixture();
  try {
    for (const name of ["A", "B", "C"]) await f.owner.pinToQuickLaunch({ name, target: appPath });
    await f.vfs.patch(`${directory}/B`, { ordinal: 101 });
    f.open();
    await settle(() => !!f.findPin("C"));
    const c = f.pin("C");
    const drag = (phase: "start" | "end", x: number): WidgetEvent => ({
      type: "drag",
      id: c.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      startX: 50,
      startY: 10,
      clientX: x,
      clientY: 10,
      deltaX: x - 50,
      deltaY: 0,
      stepX: x - 50,
      stepY: 0,
      bounds: { left: 40, top: 0, right: 60, bottom: 20, width: 20, height: 20 },
      modifiers,
    });
    f.emit(drag("start", 50));
    for (const [left, right] of [
      [0, 60],
      [0, 20],
      [20, 40],
      [40, 60],
    ]) {
      f.renderer.commandResults.push({
        type: "rect",
        rect: { left, right, top: 0, bottom: 20, width: right - left, height: 20 },
      });
    }
    f.emit(drag("end", 15));
    await settle(async () => (await f.vfs.stat(`${directory}/B`))?.ordinal === 300);
    expect((await f.vfs.stat(`${directory}/A`))?.ordinal).toBe(100);
    expect((await f.vfs.stat(`${directory}/C`))?.ordinal).toBe(200);
    expect((await f.vfs.stat(`${directory}/B`))?.ordinal).toBe(300);
  } finally {
    await f.close();
  }
});

test("disposal cancels either bootstrap frame and leaves no asynchronous patches", async () => {
  for (const frames of [0, 1]) {
    const f = await fixture();
    try {
      await f.owner.pinToQuickLaunch({ name: "Calc", target: appPath });
      f.open();
      await settle(() => !!f.findPin("Calc"));
      if (frames) f.scheduler.advance(0);
      expect(f.scheduler.pending).toBeGreaterThan(0);
      f.owner.dispose();
      f.scheduler.flush();
      expect(f.scheduler.pending).toBe(0);
      f.scheduler.advance(500);
      const batches = f.renderer.batches.length;
      await Bun.sleep(1);
      f.scheduler.advance(500);
      expect(f.renderer.batches).toHaveLength(batches);
    } finally {
      await f.close();
    }
  }
});

test("disposal invalidates pending app loads and pin context reads", async () => {
  let release!: (value: { show: () => void }) => void;
  const pending = new Promise<{ show: () => void }>((resolve) => {
    release = resolve;
  });
  let loading = false;
  let shown = false;
  const f = await fixture({
    loadAppModule: () => {
      loading = true;
      return pending;
    },
  });
  try {
    await f.owner.pinToQuickLaunch({ name: "Calc", target: appPath });
    f.open();
    await settle(() => !!f.findPin("Calc"));
    f.press(f.pin("Calc"));
    await settle(() => loading);
    f.context(f.pin("Calc"));
    f.owner.dispose();
    release({
      show: () => {
        shown = true;
      },
    });
    await Bun.sleep(10);
    expect(shown).toBe(false);
    expect(f.roots).toHaveLength(1);
    f.scheduler.flush();
    expect(f.scheduler.pending).toBe(0);
  } finally {
    await f.close();
  }
});

test("VFS re-add cancels the original exit timer; disposal cancels a later exit", async () => {
  const f = await fixture();
  try {
    await f.owner.pinToQuickLaunch({ name: "Calc", target: appPath });
    f.open();
    await settle(() => !!f.findPin("Calc"));
    f.scheduler.advance(0);
    f.scheduler.advance(0);
    await f.owner.unpinFromQuickLaunch(`${directory}/Calc`);
    await settle(() => f.findPin("Calc")?.state.paint.opacity === 0);
    await f.owner.pinToQuickLaunch({ name: "Calc", target: appPath });
    await settle(() => f.findPin("Calc")?.state.paint.opacity === 1);
    f.scheduler.advance(250);
    expect(f.pin("Calc")).toBeDefined();
    await f.owner.unpinFromQuickLaunch(`${directory}/Calc`);
    await settle(() => f.findPin("Calc")?.state.paint.opacity === 0);
    f.owner.dispose();
    f.scheduler.flush();
    expect(f.scheduler.pending).toBe(0);
  } finally {
    await f.close();
  }
});

test("retirement invalidates pending VFS rebuilds and pin creation", async () => {
  const f = await fixture();
  try {
    f.owner.dispose();
    const entries = await f.vfs.list(directory);
    let release!: (value: typeof entries) => void;
    const pending = new Promise<typeof entries>((resolve) => {
      release = resolve;
    });
    const owner = createQuickLaunchInstance({
      ...f.dependencies,
      vfs: { ...f.dependencies.vfs, list: () => pending },
    });
    const view = owner.createQuickLaunch(() => {});
    new Surface().child(view).open(f.environment);
    const pinning = owner.pinToQuickLaunch({ name: "Late", target: appPath });
    owner.dispose();
    release(entries);
    await pinning;
    await Bun.sleep(1);
    f.scheduler.flush();
    expect(await f.vfs.list(directory)).toEqual([]);
    expect(view.lifecycle).toBe("disposed");
    expect(f.scheduler.pending).toBe(0);
  } finally {
    await f.close();
  }
});

test("subscription cleanup failure still retires views and cancels pending frames", async () => {
  const f = await fixture({
    onNarrowViewportChange: () => () => {
      throw new Error("unsubscribe failed");
    },
  });
  try {
    await f.owner.pinToQuickLaunch({ name: "Calc", target: appPath });
    const view = f.open();
    await settle(() => !!f.findPin("Calc"));
    expect(() => {
      f.owner.dispose();
    }).toThrow("Quick Launch disposal failed");
    f.scheduler.flush();
    expect(view.lifecycle).toBe("disposed");
    expect(f.scheduler.pending).toBe(0);
    await f.vfs.mkAlias(`${directory}/Later`, appPath);
    f.scheduler.advance(500);
    expect(view.childNodes).toEqual([]);
  } finally {
    await f.close();
  }
});

test("a pinned app that cannot load or show gets the launch alert", async () => {
  for (const app of [
    () => Promise.reject(new Error("Cannot find module")),
    () =>
      fixturePromise(() => ({
        show: () => {
          throw new Error("no window host");
        },
      })),
  ]) {
    const f = await fixture({ loadAppModule: app });
    try {
      await f.owner.pinToQuickLaunch({ name: "Calc", target: appPath });
      f.open();
      await settle(() => !!f.findPin("Calc"));
      f.press(f.pin("Calc"));
      await settle(() => f.errors.length > 1);
      expect(f.errors).toEqual(["launch:calc", "Open pin"]);
    } finally {
      await f.close();
    }
  }
});

test("a mobile pin tile whose app cannot load gets the launch alert", async () => {
  const f = await fixture({
    isMobile: () => true,
    loadAppModule: () => Promise.reject(new Error("Cannot find module")),
  });
  try {
    await f.owner.pinToQuickLaunch({ name: "Calc", target: appPath });
    const taskbarHost = f.open();
    const mobileGrid = requiredFixtureValue(
      createMobileQuickLaunchGridFor(taskbarHost, () => {}),
      "mobile Quick Launch grid builds from the taskbar Quick Launch host",
    );
    const menuSurface = new Surface().child(mobileGrid).open(f.environment);
    await settle(() => nodes(mobileGrid).some((node) => node.state.semantics.label === "Calc"));
    const tile = requiredFixtureValue(
      nodes(mobileGrid).find((node) => node.state.semantics.label === "Calc"),
      "Calc mobile pin tile rendered",
    );
    f.press(tile);
    await settle(() => f.errors.length > 1);
    expect(f.errors).toEqual(["launch:calc", "Open pin"]);
    menuSurface.dispose();
  } finally {
    await f.close();
  }
});

test("failed non-app activation reaches the explicit error surface dependency", async () => {
  const f = await fixture({
    openEntry: () => {
      throw new Error("File opener unavailable");
    },
  });
  try {
    await f.owner.pinToQuickLaunch({ name: "Home", target: "/Home" });
    f.open();
    await settle(() => !!f.findPin("Home"));
    f.press(f.pin("Home"));
    await settle(() => f.errors.length > 0);
    expect(f.errors).toEqual(["Open pin"]);
    expect(f.calls).toEqual(["closeMenu"]);
  } finally {
    await f.close();
  }
});

test("desktop owners keep pin watches and disposal isolated", async () => {
  const first = await fixture();
  const second = await fixture();
  try {
    first.open();
    second.open();
    await first.owner.pinToQuickLaunch({ name: "First", target: appPath });
    await settle(() => !!first.findPin("First"));
    expect(second.findPin("First")).toBeUndefined();
    expect(await second.owner.isPinned(appPath)).toBe(false);
    first.owner.dispose();
    await second.owner.pinToQuickLaunch({ name: "Second", target: appPath });
    await settle(() => !!second.findPin("Second"));
    second.press(second.pin("Second"));
    await settle(() => second.calls.includes("show"));
    expect(first.calls).toEqual([]);
    expect(first.errors).toEqual([]);
  } finally {
    await first.close();
    await second.close();
  }
});

test("mobile Quick Launch hides the taskbar strip and renders a 4-column touch grid for Start menu", async () => {
  const f = await fixture({ isMobile: () => true });
  try {
    await f.owner.pinToQuickLaunch({ name: "Calc", target: appPath });
    const taskbarHost = f.open();
    expect(taskbarHost.state.layout.hidden).toBe(true);
    const mobileGrid = requiredFixtureValue(
      createMobileQuickLaunchGridFor(taskbarHost, () => f.calls.push("closeStartMenu")),
      "mobile Quick Launch grid builds from the taskbar Quick Launch host",
    );
    const menuSurface = new Surface().child(mobileGrid).open(f.environment);
    await settle(() => nodes(mobileGrid).some((node) => node.state.semantics.label === "Calc"));
    const tile = requiredFixtureValue(
      nodes(mobileGrid).find((node) => node.state.semantics.label === "Calc"),
      "Calc mobile pin tile rendered",
    );
    expect(tile.state.layout.minWidth).toEqual({ unit: "px", value: 44 });
    expect(tile.state.layout.minHeight).toEqual({ unit: "px", value: 60 });
    expect(nodes(tile).some((node) => node.state.content.text === "Calc")).toBe(true);
    f.press(tile);
    await settle(() => f.calls.includes("show"));
    expect(f.calls).toEqual(["closeStartMenu", "show"]);
    menuSurface.dispose();
  } finally {
    await f.close();
  }
});
