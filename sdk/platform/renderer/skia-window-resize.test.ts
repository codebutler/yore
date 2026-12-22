import { required as requireFixture } from "../../std/testing/required.ts";
import type { WindowFrameOptions } from "./window-frame-contract.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaPointerSample } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
function fixture(options: Partial<WindowFrameOptions> = {}) {
  const surface = requireFixture(
    kit.MakeSurface(80, 80),
    "skia-window-resize.test.ts:16: expected kit.MakeSurface(80, 80)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: {
      name: "resize",
      noTitlebar: true,
      minWidth: 40,
      minHeight: 40,
      width: 80,
      height: 80,
      ...options,
    },
  });
  const child = new Box().w(40).h(40);
  root.child(child);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 80,
        viewportHeight: 80,
        containingWidth: 80,
        containingHeight: 80,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  root.reveal(false);
  root.setActive(true);
  const tree = renderer.tree(root.frameId());
  const pointer = (extra: Partial<SkiaPointerSample> = {}) =>
    renderer.pointer(tree, {
      type: "down",
      pointerId: 1,
      x: 10,
      y: 10,
      button: 0,
      buttons: 1,
      pointerType: "mouse",
      primary: true,
      ...extra,
    });
  return {
    root,
    child,
    tree,
    renderer,
    pointer,
    mounted,
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("native resize sends shared gestures and applies geometry", () => {
  const f = fixture();
  const events: string[] = [];
  try {
    f.root.onFrameEvent((event) => events.push(event.type));
    f.pointer({ x: 75, y: 75 });
    f.pointer({ type: "move", x: 135, y: 145 });
    expect(f.root.frame()).toMatchObject({ width: 140, height: 150 });
    f.pointer({ type: "up", x: 135, y: 145, buttons: 0 });
    expect(events).toEqual(["resize-start", "resize-move", "resize-end", "geometry-settled"]);
    expect(f.tree.pointerLifetimes.size).toBe(0);
  } finally {
    f.dispose();
  }
});

test("a paced window is as large as its pacer says, and hears when it is let go", () => {
  const f = fixture();
  const asked: string[] = [];
  try {
    let drawn = { width: 80, height: 80 };
    windowSystem(f.root).setPacer({
      frame: (wanted, edge) => {
        asked.push(`${String(wanted.width)}x${String(wanted.height)} ${JSON.stringify(edge)}`);
        return { frame: { ...wanted, ...drawn }, waiting: true };
      },
      end: () => void asked.push("end"),
    });
    f.pointer({ x: 75, y: 75 });
    f.pointer({ type: "move", x: 135, y: 145 });
    expect(f.root.frame()).toMatchObject({ width: 80, height: 80 });
    drawn = { width: 140, height: 150 };
    f.pointer({ type: "move", x: 145, y: 145 });
    expect(f.root.frame()).toMatchObject({ width: 140, height: 150 });
    f.pointer({ type: "up", x: 145, y: 145, buttons: 0 });
    expect(asked).toEqual([`140x150 {"x":1,"y":1}`, `150x150 {"x":1,"y":1}`, "end"]);
    // Nobody paces it any more.
    windowSystem(f.root).setPacer(null);
    f.pointer({ x: 135, y: 145 });
    f.pointer({ type: "move", x: 145, y: 145 });
    expect(f.root.frame()).toMatchObject({ width: 150, height: 150 });
  } finally {
    f.dispose();
  }
});

for (const interrupt of ["cancel", "hide", "host", "dispose"] as const)
  test(`resize releases its exact operation on ${interrupt}`, () => {
    const f = fixture();
    try {
      f.pointer({ x: 75, y: 75 });
      f.pointer({ type: "move", x: 95, y: 95 });
      if (interrupt === "cancel") f.pointer({ type: "cancel", buttons: 0 });
      if (interrupt === "hide") {
        f.root.visible(false);
        f.root.visible(true);
      }
      if (interrupt === "host") f.renderer.cancelHostInput(f.tree, { type: "session" });
      if (interrupt === "dispose") f.mounted.dispose();
      expect(f.tree.pointerLifetimes.size).toBe(0);
      if (interrupt !== "dispose") {
        f.pointer({ type: "move", x: 150, y: 150, buttons: 0 });
        expect(f.root.frame()).toMatchObject({ width: 100, height: 100 });
      }
    } finally {
      f.dispose();
    }
  });

test("resize respects authored minima and vertical-only policy", () => {
  const f = fixture({ resizeY: true, minHeight: 65 });
  try {
    f.pointer({ x: 75, y: 75 });
    f.pointer({ type: "move", x: 5, y: 5 });
    expect(f.root.frame()).toMatchObject({ width: 80, height: 65 });
  } finally {
    f.dispose();
  }
});

test("resize-start may synchronously hide its owner without stale geometry", () => {
  const f = fixture();
  try {
    f.root.onFrameEvent((event) => {
      if (event.type === "resize-start") f.root.visible(false);
    });
    f.pointer({ x: 75, y: 75 });
    expect(f.tree.pointerLifetimes.size).toBe(0);
    expect(f.root.frame()).toMatchObject({ width: 80, height: 80 });
  } finally {
    f.dispose();
  }
});

test("resize respects body size limits including frame chrome", () => {
  const f = fixture();
  try {
    f.root.minW(60).minH(50).maxW(100).maxH(90);
    const body = f.tree.layout.windowBodyViewport(f.root.id);
    const frame = f.root.frame();
    const chromeWidth = frame.width - body.width,
      chromeHeight = frame.height - body.height;
    f.pointer({ x: frame.right - 4, y: frame.bottom - 4 });
    f.pointer({ type: "move", x: 300, y: 300 });
    expect(f.root.frame().width).toBe(100 + chromeWidth);
    expect(f.root.frame().height).toBe(90 + chromeHeight);
    f.pointer({ type: "move", x: -300, y: -300 });
    expect(f.root.frame().width).toBe(60 + chromeWidth);
    expect(f.root.frame().height).toBe(50 + chromeHeight);
  } finally {
    f.dispose();
  }
});

test("resize preserves the authored body aspect ratio", () => {
  const f = fixture({ aspectBody: "2/1" });
  try {
    f.pointer({ x: 75, y: 75 });
    f.pointer({ type: "move", x: 155, y: 145 });
    const body = f.tree.layout.windowBodyViewport(f.root.id);
    expect(body.width / body.height).toBeCloseTo(2, 1);
  } finally {
    f.dispose();
  }
});
