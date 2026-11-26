// A standalone app's window is a borderless OS window, so the OS asks where
// its titlebar and edges are: the regions come from the laid-out frame.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../../vendor/canvaskit/canvaskit.cjs";
import { required } from "../../../std/testing/required.ts";
import { themePalette } from "../../../platform/theme-palette.ts";
import { SkiaText } from "../../../platform/renderer/skia-text.ts";
import { SkiaWidgetRenderer } from "../../../platform/renderer/skia-renderer.ts";
import type { WindowFrameOptions } from "../../../platform/renderer/window-frame-contract.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Window, windowSystem } from "../widgets/window.ts";
import { windowTitlebarHeight } from "./application-window.ts";
import { WinButton } from "./frame-button.ts";
import { windowFrameNode } from "./frame-node.ts";
import { frameHitRegions, frameResizes } from "./hit-regions.ts";
import { Artboard } from "../widgets/artboard.ts";
import { Box } from "../widgets/box.ts";
import type { WidgetNode } from "../../widget-kernel.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

function laidOut(frame: WindowFrameOptions, content?: WidgetNode) {
  const surface = required(kit.MakeSurface(500, 400), "hit-regions.test.ts: a surface");
  const text = new SkiaText(kit, { ui: face, mono: face, display: face });
  const renderer = new SkiaWidgetRenderer();
  const win = new Window({ frame });
  if (content) win.child(content);
  const mounted = widgetKernel(win).mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    left: 0,
    top: 0,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 500,
        viewportHeight: 400,
        containingWidth: 500,
        containingHeight: 400,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  windowSystem(win).reveal(false);
  renderer.tree(windowSystem(win).frameId()).flush();
  return {
    win,
    dispose: () => {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

function buttons(root: WidgetNode): WinButton[] {
  const found: WinButton[] = [];
  const walk = (node: WidgetNode) => {
    if (node instanceof WinButton) found.push(node);
    for (const child of node.childNodes) walk(child);
  };
  walk(root);
  return found;
}

test("a resizable window: a titlebar drag band, its buttons excluded, eight resize edges", () => {
  const frame = { name: "probe", width: 300, height: 200 };
  const { win, dispose } = laidOut(frame);
  try {
    const regions = frameHitRegions(win);
    const drag = regions.filter((region) => region.kind === "drag");
    expect(drag).toHaveLength(1);
    const band = required(drag[0], "the drag band");
    expect(band.height).toBe(windowTitlebarHeight(frame));
    expect(band.width).toBeGreaterThan(280);
    // Window points: the band is at the frame's top, inside its 1px edge.
    expect(band.y).toBeLessThanOrEqual(1);

    // Every caption button (close, minimize, maximize, roll-up) answers
    // normal before the band, so a press on one reaches the button.
    const frameRect = windowFrameNode(win).measureLayout();
    const controls = buttons(windowFrameNode(win));
    expect(controls.length).toBe(4);
    const before = regions.slice(0, regions.indexOf(band));
    for (const control of controls) {
      const rect = control.measureLayout();
      expect(before).toContainEqual({
        x: rect.left - frameRect.left,
        y: rect.top - frameRect.top,
        width: rect.width,
        height: rect.height,
        kind: "normal",
      });
    }
    // The title opens the Command Palette: a press on it is not a drag.
    expect(before.filter((region) => region.kind === "normal").length).toBe(5);

    const edges = regions.filter((region) => region.kind !== "drag" && region.kind !== "normal");
    expect(new Set(edges.map((region) => region.kind))).toEqual(
      new Set([
        "top-left",
        "top",
        "top-right",
        "right",
        "bottom-right",
        "bottom",
        "bottom-left",
        "left",
      ]),
    );
    const at = (kind: string) => edges.filter((region) => region.kind === kind);
    // The edges hug the frame's laid-out size; the grip is resizing too.
    expect(at("right")[0]?.x).toBe(frameRect.width - 4);
    expect(at("bottom")[0]?.y).toBe(frameRect.height - 4);
    expect(at("bottom-right").length).toBe(2);
    // A resize edge answers before the drag band it overlaps.
    expect(regions.indexOf(required(at("top")[0], "top edge"))).toBeLessThan(regions.indexOf(band));
  } finally {
    dispose();
  }
});

test("a window that cannot resize has no resize regions", () => {
  const { win, dispose } = laidOut({ name: "fixed", width: 240, height: 160, noResize: true });
  try {
    const regions = frameHitRegions(win);
    expect(regions.filter((region) => region.kind === "drag")).toHaveLength(1);
    expect(regions.every((region) => region.kind === "drag" || region.kind === "normal")).toBe(
      true,
    );
  } finally {
    dispose();
  }
});

test("a window frame drawn inside the content is not the window's frame", () => {
  // Wrench's form designer: a picture of a window, real chrome widgets
  // (`buildWindowChrome`), inside a window that cannot resize.
  const board = new Artboard().surface(new Box().w(120).h(80));
  board.windowFrame().look({ title: "Form1" });
  const { win, dispose } = laidOut(
    { name: "designer", width: 400, height: 300, noResize: true },
    board,
  );
  try {
    const regions = frameHitRegions(win);
    expect(regions.filter((region) => region.kind === "drag")).toHaveLength(1);
    // Only the window's own caption buttons and title.
    expect(regions.filter((region) => region.kind === "normal")).toHaveLength(
      buttons(windowFrameNode(win)).length - buttons(win).length + 1,
    );
    expect(buttons(win).length).toBeGreaterThan(0);
    expect(regions.every((region) => region.kind === "drag" || region.kind === "normal")).toBe(
      true,
    );
    expect(frameResizes(win)).toBe(false);
  } finally {
    dispose();
  }
});

test("a frame with no titlebar has no drag band", () => {
  const { win, dispose } = laidOut({ name: "bare", width: 240, height: 160, noTitlebar: true });
  try {
    expect(frameHitRegions(win).some((region) => region.kind === "drag")).toBe(false);
  } finally {
    dispose();
  }
});
