import "../../sdk/system/apps/internal/app-service-test-fixture.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../sdk/gui/widget-kernel.ts";
import type { Rect, WidgetId } from "../../sdk/platform/renderer/types.ts";
import type { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import { Box } from "../../sdk/gui/toolkit.ts";
import { installDesktopEnvironment } from "../../sdk/system/environment/internal/ui-environment.ts";
import { add, remove } from "../../sdk/system/tray.ts";
import { createTray } from "./tray.ts";

const modifiers = { shift: false, alt: false, ctrl: false, meta: false };

function measured(rect: Rect) {
  return { type: "rect" as const, rect };
}

function installStub() {
  return installDesktopEnvironment({
    disposed: false,
    services: {
      preferences: {
        read: () => ({ reducedMotion: true }),
      },
    },
  } as unknown as UiEnvironment);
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
  const uninstall = installStub();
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
    add({
      id: "tray-menu-test",
      label: "Volume",
      onContextMenu: (sample) => {
        iconHits.push(`${sample.x},${sample.y}`);
      },
    });
    add({
      id: "tray-plain-test",
      label: "Calendar",
    });
    const [menuIcon, plainIcon] = tray.childNodes;
    expect(menuIcon).toBeDefined();
    expect(plainIcon).toBeDefined();

    renderer.commandResults.push(measured(bounds), measured(bounds));
    expect(renderer.emit(contextPress(menuIcon!.id))).toEqual({ type: "consume" });
    expect(iconHits).toEqual(["12,14"]);
    expect(parentHits).toEqual([]);

    renderer.commandResults.push(measured(bounds), measured(bounds));
    expect(renderer.emit(contextPress(plainIcon!.id))).toEqual({ type: "prevent-default" });
    expect(parentHits).toEqual(["bar"]);
  } finally {
    mounted.dispose();
    remove("tray-menu-test");
    remove("tray-plain-test");
    uninstall();
  }
});

test("an icon re-added while it fades out replaces its old row at once", () => {
  const uninstall = installStub();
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
    uninstall();
  }
});

test("a raster tray icon renders its pixels on a canvas", () => {
  const uninstall = installStub();
  const tray = createTray();
  const renderer = new RecordingRenderer();
  const mounted = tray.mount(renderer, "tray-pixels");
  const kinds = (node: { kind: string; childNodes: readonly unknown[] }): string[] => [
    node.kind,
    ...node.childNodes.flatMap((child) => kinds(child as typeof node)),
  ];
  try {
    // A guest's notification icon (Wine's Shell_NotifyIcon) arrives as pixels.
    add({
      id: "tray-pixels-test",
      label: "mIRC",
      pixels: { width: 2, height: 2, data: new Uint8ClampedArray(16).fill(255) },
    });
    expect(kinds(tray)).toContain("canvas");
  } finally {
    mounted.dispose();
    remove("tray-pixels-test");
    uninstall();
  }
});
