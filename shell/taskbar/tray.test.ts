import { installAppRuntimeFixture } from "../../sdk/system/apps/internal/app-service-test-fixture.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import type { Rect, WidgetId } from "../../sdk/platform/renderer/types.ts";
import { Box, Menu } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { signal } from "../../sdk/std/signal.ts";
import { required } from "../../sdk/std/testing/required.ts";
import {
  add,
  onClick,
  onContextMenu,
  remove,
  setPixels,
  flashActivity,
} from "../../sdk/system/tray.ts";
import { putIcon } from "../../sdk/system/tray/internal/model.ts";
import { fillScreen } from "../../sdk/gui/internal/full-screen.ts";
import { installScreens } from "../../sdk/platform/screens.ts";
import { Z_LAYERS } from "../../sdk/platform/z-bands.ts";
import { taskbarCovered, taskbarOverlaid } from "./covered.ts";
import { createTrayInstance } from "./tray-instance.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
installAppRuntimeFixture(beforeAll, afterAll);

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function measured(rect: Rect) {
  return { type: "rect" as const, rect };
}

function setup(mobile = false) {
  const host = recordingEnvironment(mobile ? 390 : 1024, false);
  const mountedRoots: WidgetNode[] = [];
  const origMount = host.environment.mount.bind(host.environment);
  host.environment.mount = (root, options) => {
    mountedRoots.push(root);
    const handle = origMount(root, options);
    return {
      ...handle,
      dispose() {
        const index = mountedRoots.indexOf(root);
        if (index >= 0) mountedRoots.splice(index, 1);
        handle.dispose();
      },
    };
  };
  const instance = createTrayInstance({
    desktopEnvironment: () => host.environment,
    isMobile: () => mobile,
    isVertical: (edge) => edge === "left" || edge === "right",
    taskbarEdge: signal(mobile ? "top" : "bottom"),
  });
  return { ...host, ...instance, mountedRoots };
}

function press(
  id: WidgetId,
  bounds: Rect = { left: 0, top: 0, right: 40, bottom: 40, width: 40, height: 40 },
) {
  return {
    type: "press" as const,
    id,
    button: 0,
    clientX: bounds.left + bounds.width / 2,
    clientY: bounds.top + bounds.height / 2,
    clickCount: 1,
    bounds,
    modifiers,
  };
}

function collectNodes(root: WidgetNode): WidgetNode[] {
  return [root, ...root.childNodes.flatMap(collectNodes)];
}

function findMountedPopup(roots: readonly WidgetNode[]): WidgetNode | null {
  for (const root of roots) {
    if (
      root.lifecycle !== "disposed" &&
      widgetKernel(root).state.content.elementId === "yore-tray-popup"
    ) {
      return root;
    }
  }
  return null;
}

function queuePopupMeasures(renderer: RecordingRenderer, trayRect: Rect, popupRect: Rect) {
  // positionPopup measures popup + tray host; surface.enter() also measures popup once.
  renderer.commandResults.push(measured(popupRect), measured(trayRect), measured(popupRect));
}

function contextPress(id: WidgetId) {
  return {
    type: "context-press" as const,
    id,
    clientX: 12,
    clientY: 14,
    modifiers,
  };
}

test("a tray icon with its own menu consumes the right-click before the taskbar menu", () => {
  const { createTray, environment } = setup();
  const parentHits: string[] = [];
  const iconHits: string[] = [];
  const parent = new Box().onRightClick(() => {
    parentHits.push("bar");
  });
  const tray = createTray();
  parent.child(tray);
  const renderer = new RecordingRenderer();
  const mounted = parent.mount(renderer, "tray-menu");
  const bounds = { left: 0, top: 0, right: 18, bottom: 18, width: 18, height: 18 };
  try {
    add({ id: "tray-menu-test", label: "Volume" });
    onContextMenu("tray-menu-test", (sample) => {
      iconHits.push(`${String(sample.x)},${String(sample.y)}`);
    });
    add({
      id: "tray-plain-test",
      label: "Calendar",
    });
    const [menuIcon, plainIcon] = tray.childNodes;
    expect(menuIcon).toBeDefined();
    expect(plainIcon).toBeDefined();

    renderer.commandResults.push(measured(bounds), measured(bounds));
    expect(renderer.emit(contextPress(menuIcon.id))).toEqual({ type: "consume" });
    expect(iconHits).toEqual(["12,14"]);
    expect(parentHits).toEqual([]);

    renderer.commandResults.push(measured(bounds), measured(bounds));
    expect(renderer.emit(contextPress(plainIcon.id))).toEqual({ type: "prevent-default" });
    expect(parentHits).toEqual(["bar"]);
  } finally {
    mounted.dispose();
    remove("tray-menu-test");
    remove("tray-plain-test");
    environment.dispose();
  }
});

test("over a window that covers the taskbar, only what must stay in sight shows, with its menu", async () => {
  for (const mobile of [false, true]) {
    const host = setup(mobile);
    const corner = () =>
      host.mountedRoots.find(
        (root) => widgetKernel(root).state.content.elementId === "yore-tray-corner",
      );
    const mounted = host.environment.mount(host.createTray());
    const icon = {
      id: "seen",
      label: "Your desktop is viewed",
      inSight: true,
      menu: new Menu().add(new Menu("Disconnect")),
    };
    try {
      add({ id: "plain", label: "Volume" });
      putIcon(icon);
      expect(corner()).toBeUndefined();
      taskbarCovered.set(true);
      const ids = (root: WidgetNode | undefined) =>
        root?.childNodes.map((node) => widgetKernel(node).state.content.elementId);
      expect(ids(corner())).toEqual(["seen"]);
      const [shown] = corner()?.childNodes ?? [];
      const before = host.mountedRoots.length;
      const tile = required(shown, "the icon in the corner");
      const at = { left: 300, top: 8, right: 328, bottom: 36, width: 28, height: 28 };
      const menuBox = { left: 0, top: 0, right: 100, bottom: 60, width: 100, height: 60 };
      const command = host.renderer.command.bind(host.renderer);
      host.renderer.command = (tree, request) =>
        request.type === "measure" || request.type === "measure-layout"
          ? measured(request.id === tile.id ? at : menuBox)
          : command(tree, request);
      host.renderer.emit(press(tile.id, at));
      // A menu opens once its rows are known.
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(host.mountedRoots.length).toBeGreaterThan(before);
      // It hangs under the icon, right edge at right edge.
      const menu = required(host.mountedRoots.at(-1), "the menu");
      expect(widgetKernel(menu).state.layout).toMatchObject({
        left: { unit: "px", value: at.right - menuBox.width },
        top: { unit: "px", value: at.bottom },
      });
      remove("seen");
      expect(corner()).toBeUndefined();
      putIcon(icon);
      expect(ids(corner())).toEqual(["seen"]);
      taskbarCovered.set(false);
      expect(corner()).toBeUndefined();
      // Another program's panel, or a film of the desktop's own, over the taskbar.
      taskbarOverlaid.set(true);
      expect(ids(corner())).toEqual(["seen"]);
      const film = fillScreen(new Box(), () => ({ left: 0, top: 0, width: 1, height: 1 }));
      taskbarOverlaid.set(false);
      expect(ids(corner())).toEqual(["seen"]);
      const root = corner();
      expect(root && widgetKernel(root).state.layout.zIndex).toBe(Z_LAYERS.inSight);
      film();
      expect(corner()).toBeUndefined();
      // One on a screen the taskbar is not on leaves the taskbar's own in sight.
      const one = installScreens({
        read: () => [
          { left: 0, top: 0, width: 800, height: 600 },
          { left: 800, top: 0, width: 800, height: 600 },
        ],
        subscribe: () => () => {},
      });
      const beside = fillScreen(new Box(), () => ({ left: 900, top: 0, width: 1, height: 1 }));
      expect(corner()).toBeUndefined();
      const over = fillScreen(new Box(), () => ({ left: 100, top: 0, width: 1, height: 1 }));
      expect(ids(corner())).toEqual(["seen"]);
      over();
      expect(corner()).toBeUndefined();
      beside();
      one();
      taskbarCovered.set(true);
      mounted.dispose();
      expect(corner()).toBeUndefined();
    } finally {
      taskbarCovered.set(false);
      taskbarOverlaid.set(false);
      remove("plain");
      remove("seen");
      host.environment.dispose();
    }
  }
});

test("an icon re-added while it fades out replaces its old row at once", () => {
  const { createTray, environment } = setup();
  const tray = createTray();
  const mounted = tray.mount(new RecordingRenderer(), "tray-readd");
  try {
    add({ id: "tray-readd-test", label: "Play" });
    remove("tray-readd-test");
    expect(tray.childNodes.length).toBe(1); // still fading out
    add({ id: "tray-readd-test", label: "Stop" });
    expect(tray.childNodes.length).toBe(1);
  } finally {
    mounted.dispose();
    remove("tray-readd-test");
    environment.dispose();
  }
});

test("a raster tray icon renders its pixels on a canvas", () => {
  const { createTray, environment } = setup();
  const tray = createTray();
  const renderer = new RecordingRenderer();
  const mounted = tray.mount(renderer, "tray-pixels");
  const kinds = (node: { kind: string; childNodes: readonly unknown[] }): string[] => [
    node.kind,
    ...node.childNodes.flatMap((child) => kinds(child as typeof node)),
  ];
  try {
    // A guest's notification icon (Wine's Shell_NotifyIcon) arrives as pixels.
    add({ id: "tray-pixels-test", label: "mIRC" });
    setPixels("tray-pixels-test", 2, 2, new Uint8Array(16).fill(255));
    expect(kinds(tray)).toContain("canvas");
  } finally {
    mounted.dispose();
    remove("tray-pixels-test");
    environment.dispose();
  }
});

test("tray teardown cancels bootstrap, activity, entrance and exit work without losing the shared model", () => {
  const host = setup();
  const tray = host.createTray();
  const mounted = tray.mount(host.renderer, "tray-lifetime");
  add({ id: "tray-lifetime", icon: "px-mail" });
  host.finishBootstrap();
  host.scheduler.advance(16);
  expect(host.scheduler.pending).toBe(1);
  mounted.dispose();
  expect(host.scheduler.pending).toBe(0);
  const rebuilt = host.createTray();
  const mountedAgain = rebuilt.mount(host.renderer, "tray-rebuilt");
  expect(rebuilt.childNodes.length).toBe(1);
  host.finishBootstrap();
  host.scheduler.advance(16);
  host.scheduler.advance(16);
  flashActivity("tray-lifetime");
  add({ id: "tray-enter", icon: "px-mail" });
  remove("tray-lifetime");
  expect(host.scheduler.pending).toBe(3);
  mountedAgain.dispose();
  expect(host.scheduler.pending).toBe(0);
  const patches = host.renderer.batches.length;
  host.scheduler.advance(500);
  expect(host.renderer.batches.length).toBe(patches);
  remove("tray-enter");
  host.environment.dispose();
});

test("mobile tray shows a compact mini-icon grid capped at 8 slots and opens a popup below with all full-sized icons", async () => {
  const host = setup(true);
  const tray = host.createTray();
  const mounted = host.environment.mount(tray);
  const ids = Array.from({ length: 9 }, (_, i) => `mobile-tray-${String(i + 1)}`);
  const clicks: string[] = [];
  const menus: string[] = [];
  try {
    for (const id of ids) {
      add({ id, icon: "px-mail", label: `App ${id}` });
    }
    onClick("mobile-tray-1", () => {
      clicks.push("mobile-tray-1");
    });
    onContextMenu("mobile-tray-9", (sample) => {
      menus.push(`${String(sample.x)},${String(sample.y)}`);
    });

    // The taskbar trigger holds a single compact grid child capped at 4x2 = 8 slots.
    expect(tray.childNodes.length).toBe(1);
    const miniGrid = tray.childNodes[0];
    expect(miniGrid).toBeDefined();
    expect(widgetKernel(miniGrid).state.content.elementId).toBe("yore-tray-grid");
    expect(widgetKernel(miniGrid).state.layout.mode).toBe("grid");
    expect(widgetKernel(miniGrid).state.layout.columns).toBe(4);
    expect(miniGrid.childNodes.length).toBe(8);
    expect(findMountedPopup(host.mountedRoots)).toBeNull();

    // Clicking the compact tray opens the popup below with all 9 full-sized labeled tiles.
    const trayRect = { left: 240, top: 0, right: 316, bottom: 44, width: 76, height: 44 };
    const popupRect = { left: 0, top: 0, right: 294, bottom: 200, width: 294, height: 200 };
    queuePopupMeasures(host.renderer, trayRect, popupRect);
    host.renderer.emit(press(tray.id, trayRect), host.renderer.mounts[0]);

    const popup = findMountedPopup(host.mountedRoots);
    expect(popup).not.toBeNull();
    if (!popup) throw new Error("expected popup");
    const popupLayout = widgetKernel(popup).state.layout;
    expect(popupLayout.top).toEqual({ value: 48, unit: "px" });
    const popupGrid = popup.childNodes[0];
    expect(popupGrid).toBeDefined();
    expect(popupGrid.childNodes.length).toBe(9);
    const firstTile = popupGrid.childNodes[0];
    expect(firstTile).toBeDefined();
    expect(widgetKernel(firstTile).state.content.elementId).toBe("mobile-tray-1");
    expect(widgetKernel(firstTile).state.layout.width).toEqual({ value: 64, unit: "px" });
    expect(widgetKernel(firstTile).state.layout.height).toEqual({ value: 58, unit: "px" });
    expect(
      collectNodes(firstTile).some((node) => node.state.content.text === "App mobile-tray-1"),
    ).toBe(true);

    // Tapping an icon inside the popup invokes its handler and closes the popup.
    const popupMount = host.renderer.mounts.find((m) => m.root.id === popup.id);
    host.renderer.emit(press(firstTile.id), popupMount);
    expect(clicks).toEqual(["mobile-tray-1"]);
    host.scheduler.advance(200);
    await Promise.resolve();
    expect(findMountedPopup(host.mountedRoots)).toBeNull();

    // Reopen and right-click the 9th (overflowed) icon inside the popup.
    queuePopupMeasures(host.renderer, trayRect, popupRect);
    host.renderer.emit(press(tray.id, trayRect), host.renderer.mounts[0]);
    const popupAgain = findMountedPopup(host.mountedRoots);
    expect(popupAgain).not.toBeNull();
    if (!popupAgain) throw new Error("expected popup to reopen");
    const ninthTile = collectNodes(popupAgain).find(
      (node) => widgetKernel(node).state.content.elementId === "mobile-tray-9",
    );
    expect(ninthTile).toBeDefined();
    if (!ninthTile) throw new Error("expected 9th icon in popup");
    const popupAgainMount = host.renderer.mounts.find((m) => m.root.id === popupAgain.id);
    host.renderer.commandResults.push(
      measured({ left: 0, top: 0, right: 40, bottom: 40, width: 40, height: 40 }),
    );
    expect(host.renderer.emit(contextPress(ninthTile.id), popupAgainMount)).toEqual({
      type: "consume",
    });
    expect(menus).toEqual(["12,14"]);
    host.scheduler.advance(200);
    await Promise.resolve();
    expect(findMountedPopup(host.mountedRoots)).toBeNull();
  } finally {
    mounted.dispose();
    for (const id of ids) remove(id);
    host.environment.dispose();
  }
});

test("mobile tray popup closes on trigger toggle, outside press, Escape, last icon removal, and tray teardown", async () => {
  const host = setup(true);
  const tray = host.createTray();
  const mounted = host.environment.mount(tray);
  const trayMount = host.renderer.mounts[0];
  const trayRect = { left: 260, top: 0, right: 304, bottom: 40, width: 44, height: 40 };
  const popupRect = { left: 0, top: 0, right: 62, bottom: 58, width: 62, height: 58 };
  try {
    add({ id: "mobile-close-1", icon: "px-mail", label: "Mail" });

    // Open, ignore outside-press on the trigger itself, then toggle closed via trigger click.
    queuePopupMeasures(host.renderer, trayRect, popupRect);
    host.renderer.emit(press(tray.id, trayRect), trayMount);
    const firstPopup = findMountedPopup(host.mountedRoots);
    expect(firstPopup).not.toBeNull();
    if (!firstPopup) throw new Error("expected popup");
    const firstPopupMount = host.renderer.mounts.find((m) => m.root.id === firstPopup.id);
    host.renderer.emit(
      {
        type: "outside-press",
        id: firstPopup.id,
        clientX: 10,
        clientY: 10,
        targetWidgets: [tray.id],
      },
      firstPopupMount,
    );
    expect(findMountedPopup(host.mountedRoots)).toBe(firstPopup);
    host.renderer.emit(press(tray.id, trayRect), trayMount);
    host.scheduler.advance(200);
    await Promise.resolve();
    expect(findMountedPopup(host.mountedRoots)).toBeNull();

    // Open and close via outside press elsewhere.
    queuePopupMeasures(host.renderer, trayRect, popupRect);
    host.renderer.emit(press(tray.id, trayRect), trayMount);
    const secondPopup = findMountedPopup(host.mountedRoots);
    expect(secondPopup).not.toBeNull();
    if (!secondPopup) throw new Error("expected popup");
    const secondPopupMount = host.renderer.mounts.find((m) => m.root.id === secondPopup.id);
    host.renderer.emit(
      {
        type: "outside-press",
        id: secondPopup.id,
        clientX: 20,
        clientY: 300,
        targetWidgets: [],
      },
      secondPopupMount,
    );
    host.scheduler.advance(200);
    await Promise.resolve();
    expect(findMountedPopup(host.mountedRoots)).toBeNull();

    // Open and close via Escape key.
    queuePopupMeasures(host.renderer, trayRect, popupRect);
    host.renderer.emit(press(tray.id, trayRect), trayMount);
    expect(findMountedPopup(host.mountedRoots)).not.toBeNull();
    host.keyboard.dispatch({
      kind: "down",
      key: "Escape",
      code: "Escape",
      keyCode: 27,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
    host.scheduler.advance(200);
    await Promise.resolve();
    expect(findMountedPopup(host.mountedRoots)).toBeNull();

    // Open and remove the last icon -> popup closes automatically.
    queuePopupMeasures(host.renderer, trayRect, popupRect);
    host.renderer.emit(press(tray.id, trayRect), trayMount);
    expect(findMountedPopup(host.mountedRoots)).not.toBeNull();
    remove("mobile-close-1");
    host.scheduler.advance(200);
    await Promise.resolve();
    expect(findMountedPopup(host.mountedRoots)).toBeNull();

    // Open and dispose the tray -> popup is disposed immediately with no pending work.
    add({ id: "mobile-close-2", icon: "px-mail", label: "Mail" });
    queuePopupMeasures(host.renderer, trayRect, popupRect);
    host.renderer.emit(press(tray.id, trayRect), trayMount);
    expect(findMountedPopup(host.mountedRoots)).not.toBeNull();
    mounted.dispose();
    expect(findMountedPopup(host.mountedRoots)).toBeNull();
    expect(host.scheduler.pending).toBe(0);
  } finally {
    mounted.dispose();
    remove("mobile-close-1");
    remove("mobile-close-2");
    host.environment.dispose();
  }
});
