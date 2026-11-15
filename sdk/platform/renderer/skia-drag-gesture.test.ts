import { required as requireFixture } from "../../std/testing/required.ts";
// The Skia renderer reports pointers; the shared kernel turns them into the
// `drag` events every `onDrag` widget hears. Before that was shared, only the
// DOM renderer recognized drags, so on Skia the desktop's rubber band,
// SplitView dividers, Tree/DataTable drags and SeekBar scrubbing never moved.

import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { rgbColor } from "../../gui/internal/widgets/widget.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaPointerSample } from "./skia-renderer.ts";
import type { WidgetEvent } from "./types.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

type DragSample = Extract<WidgetEvent, { type: "drag" }>;

function mountDragArea() {
  const drags: DragSample[] = [];
  const clicks: number[] = [];
  const blocked = new Box()
    .absolute()
    .left(150)
    .top(0)
    .w(50)
    .h(50)
    .background(rgbColor(200, 0, 0))
    .noDrag();
  const root = new Box().w(200).h(100).child(blocked);
  root.onDrag((event) => {
    drags.push(event);
    return { type: "prevent-default" };
  });
  root.onClick(() => {
    clicks.push(1);
  });
  const surface = requireFixture(
    kit.MakeSurface(300, 100),
    "skia-drag-gesture.test.ts:42: expected kit.MakeSurface(300, 100)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 300,
        viewportHeight: 100,
        containingWidth: 300,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  renderer.draw(tree);
  const pointer = (type: SkiaPointerSample["type"], x: number, y = 20) =>
    renderer.pointer(tree, {
      type,
      x,
      y,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: type === "up" || type === "cancel" ? 0 : 1,
    });
  return {
    renderer,
    tree,
    drags,
    clicks,
    pointer,
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("a Skia pointer stream drags its owner, past its edge, and swallows the click", () => {
  const area = mountDragArea();
  try {
    area.pointer("move", 20);
    area.pointer("down", 20);
    area.pointer("move", 60, 30);
    // Past the owner's right edge: the drag holds the stream.
    area.pointer("move", 260, 40);
    area.pointer("up", 260, 40);
    expect(area.drags.map((event) => event.phase)).toEqual(["start", "move", "move", "end"]);
    expect(area.drags[1]).toMatchObject({ deltaX: 40, deltaY: 10 });
    expect(area.drags[3]).toMatchObject({ startX: 20, clientX: 260, deltaY: 20 });
    expect(area.clicks).toEqual([]);

    // A press that does not travel still clicks.
    area.pointer("down", 30);
    area.pointer("up", 31);
    expect(area.clicks).toEqual([1]);
  } finally {
    area.dispose();
  }
});

test("a press through a no-drag child starts no Skia drag", () => {
  const area = mountDragArea();
  try {
    area.pointer("down", 170);
    area.pointer("move", 100);
    area.pointer("up", 100);
    expect(area.drags).toEqual([]);
  } finally {
    area.dispose();
  }
});

test("a host-cancelled Skia pointer cancels the drag", () => {
  const area = mountDragArea();
  try {
    area.pointer("down", 20);
    area.pointer("move", 50);
    area.renderer.cancelHostInput(area.tree, { type: "pointer", pointerId: 1 });
    expect(area.drags.map((event) => event.phase)).toEqual(["start", "move", "cancel"]);
  } finally {
    area.dispose();
  }
});
