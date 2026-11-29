import { installAppRuntimeFixture } from "../../sdk/system/apps/internal/app-service-test-fixture.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import type { Rect, WidgetId } from "../../sdk/platform/renderer/types.ts";
import { Box } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { signal } from "../../sdk/std/signal.ts";
import { add, onContextMenu, remove, setPixels, flashActivity } from "../../sdk/system/tray.ts";
import { createTrayInstance } from "./tray-instance.ts";
installAppRuntimeFixture(beforeAll, afterAll);

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function measured(rect: Rect) {
  return { type: "rect" as const, rect };
}

function setup() {
  const host = recordingEnvironment(1024, false);
  const instance = createTrayInstance({
    desktopEnvironment: () => host.environment,
    isMobile: () => false,
    isVertical: (edge) => edge === "left" || edge === "right",
    taskbarEdge: signal("bottom"),
  });
  return { ...host, ...instance };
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
