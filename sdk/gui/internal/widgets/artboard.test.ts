import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { signal } from "../../../std/signal.ts";
import type { WidgetId } from "../../../platform/renderer/types.ts";
import { Box } from "./box.ts";
import { Artboard, type ArtboardResize, type ArtboardResizeOptions } from "./artboard.ts";

const bounds = { left: 0, top: 0, right: 9, bottom: 9, width: 9, height: 9 };

function setup(options: ArtboardResizeOptions = {}) {
  const size = signal({ width: 200, height: 100 });
  const changes: ArtboardResize[] = [];
  const art = new Box();
  const board = new Artboard()
    .surface(art)
    .bindSurfaceSize(size)
    .resizable(options)
    .onSurfaceResize((change) => changes.push(change));
  const renderer = new RecordingRenderer();
  widgetKernel(board).mount(renderer, "root");
  const [stage, outline, extent, ...handles] = board.childNodes;
  function pointer(id: WidgetId, phase: "down" | "move" | "up" | "cancel", x: number, y: number) {
    renderer.emit({
      type: "pointer",
      id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: phase === "up" || phase === "cancel" ? 0 : 1,
      clientX: x,
      clientY: y,
      pressure: 0.5,
      bounds,
      modifiers: { ctrl: false, meta: false, shift: false, alt: false },
    });
  }
  return { size, changes, art, board, stage, outline, extent, handles, renderer, pointer };
}

const px = (value: number) => ({ unit: "px", value });

test("the surface sits 1px inside the bevel at the bound size", () => {
  const { stage, art, size } = setup();
  expect(stage.childNodes[0]).toBe(art);
  expect(widgetKernel(stage).state.layout.left).toEqual(px(1));
  expect(widgetKernel(stage).state.layout.top).toEqual(px(1));
  expect(widgetKernel(stage).state.layout.width).toEqual(px(200));
  expect(widgetKernel(stage).state.layout.height).toEqual(px(100));
  size.set({ width: 64, height: 48 });
  expect(widgetKernel(stage).state.layout.width).toEqual(px(64));
  expect(widgetKernel(stage).state.layout.height).toEqual(px(48));
});

test("handles straddle the right edge, bottom edge and corner, and follow the size", () => {
  const { handles, size } = setup();
  const at = () =>
    handles.map((h) => [widgetKernel(h).state.layout.left, widgetKernel(h).state.layout.top]);
  // INSET 1 + edge − HANDLE_HALF 4.
  expect(at()).toEqual([
    [px(197), px(47)],
    [px(97), px(97)],
    [px(197), px(97)],
  ]);
  size.set({ width: 51, height: 31 });
  expect(at()).toEqual([
    [px(48), px(13)],
    [px(23), px(28)],
    [px(48), px(28)],
  ]);
});

test("a right-edge drag previews width only, then commits; the widget never self-resizes", () => {
  const { handles, outline, stage, changes, pointer } = setup();
  const right = handles[0];
  pointer(right.id, "down", 500, 300);
  expect(widgetKernel(outline).state.layout.hidden).toBe(false);
  expect(widgetKernel(outline).state.layout.width).toEqual(px(200));
  pointer(right.id, "move", 530, 380);
  pointer(right.id, "move", 530, 390); // same proposal: no repeat
  pointer(right.id, "up", 540, 390);
  expect(changes).toEqual([
    { width: 230, height: 100, phase: "preview" },
    { width: 230, height: 100, phase: "commit" },
  ]);
  expect(widgetKernel(outline).state.layout.hidden).toBe(true);
  // The app has not written its size yet.
  expect(widgetKernel(stage).state.layout.width).toEqual(px(200));
});

test("bottom drags height only; the corner drags both", () => {
  const { handles, changes, pointer } = setup();
  pointer(handles[1].id, "down", 0, 0);
  pointer(handles[1].id, "move", 70, 25);
  pointer(handles[1].id, "up", 70, 25);
  pointer(handles[2].id, "down", 0, 0);
  pointer(handles[2].id, "move", 10, -20);
  pointer(handles[2].id, "up", 10, -20);
  expect(changes.filter((c) => c.phase === "commit")).toEqual([
    { width: 200, height: 125, phase: "commit" },
    { width: 210, height: 80, phase: "commit" },
  ]);
});

test("proposals snap, then clamp to min and max per axis", () => {
  const { handles, changes, pointer } = setup({
    min: { width: 40, height: 20 },
    max: { width: 300, height: 300 },
    snap: 8,
  });
  const corner = handles[2];
  pointer(corner.id, "down", 0, 0);
  pointer(corner.id, "move", 13, 13); // 213→216, 113→112
  pointer(corner.id, "move", -1000, -1000);
  pointer(corner.id, "move", 1000, 1000);
  pointer(corner.id, "up", 1000, 1000);
  expect(changes).toEqual([
    { width: 216, height: 112, phase: "preview" },
    { width: 40, height: 20, phase: "preview" },
    { width: 300, height: 300, phase: "preview" },
    { width: 300, height: 300, phase: "commit" },
  ]);
});

test("a lost pointer cancels with the size the drag started from", () => {
  const { handles, outline, changes, pointer } = setup();
  pointer(handles[2].id, "down", 0, 0);
  pointer(handles[2].id, "move", 50, 50);
  pointer(handles[2].id, "cancel", 50, 50);
  expect(changes.at(-1)).toEqual({ width: 200, height: 100, phase: "cancel" });
  expect(widgetKernel(outline).state.layout.hidden).toBe(true);
});

test("edges choose the handles; noResize removes them", () => {
  const { board } = setup({ edges: ["corner"] });
  expect(board.childNodes).toHaveLength(4);
  board.noResize();
  expect(board.childNodes).toHaveLength(3);
});

test("removing the handles cancels an in-progress drag so the next ones work", () => {
  const { handles, outline, changes, pointer, board } = setup();
  pointer(handles[2].id, "down", 0, 0);
  pointer(handles[2].id, "move", 40, 30);
  expect(widgetKernel(outline).state.layout.hidden).toBe(false);
  board.noResize();
  expect(changes.at(-1)).toEqual({ width: 200, height: 100, phase: "cancel" });
  expect(widgetKernel(outline).state.layout.hidden).toBe(true);
  expect(board.childNodes).toHaveLength(3);

  board.resizable();
  const corner = board.childNodes[5];
  pointer(corner.id, "down", 0, 0);
  pointer(corner.id, "move", 20, 10);
  pointer(corner.id, "up", 20, 10);
  expect(changes.filter((change) => change.phase === "commit")).toEqual([
    { width: 220, height: 110, phase: "commit" },
  ]);
});

test("surface insets make room for a decoration; handles and outline sit on its outer edge", () => {
  const { handles, outline, stage, changes, pointer, board } = setup({ snap: 10 });
  const insets = signal({ left: 1, top: 21, right: 1, bottom: 0 });
  board.bindSurfaceInsets(insets);
  // The stage is the outer box: 1 + 200 + 1 by 21 + 100.
  expect(widgetKernel(stage).state.layout.width).toEqual(px(202));
  expect(widgetKernel(stage).state.layout.height).toEqual(px(121));
  const at = () =>
    handles.map((h) => [widgetKernel(h).state.layout.left, widgetKernel(h).state.layout.top]);
  expect(at()).toEqual([
    [px(1 + 202 - 4), px(1 + 61 - 4)],
    [px(1 + 101 - 4), px(1 + 121 - 4)],
    [px(1 + 202 - 4), px(1 + 121 - 4)],
  ]);
  // Proposals, snapping and reports stay in inner (client) units.
  const corner = handles[2];
  pointer(corner.id, "down", 500, 300);
  expect(widgetKernel(outline).state.layout.width).toEqual(px(202));
  expect(widgetKernel(outline).state.layout.height).toEqual(px(121));
  pointer(corner.id, "move", 534, 322);
  expect(widgetKernel(outline).state.layout.width).toEqual(px(232));
  expect(widgetKernel(outline).state.layout.height).toEqual(px(141));
  pointer(corner.id, "up", 534, 322);
  expect(changes).toEqual([
    { width: 230, height: 120, phase: "preview" },
    { width: 230, height: 120, phase: "commit" },
  ]);
  insets.set({ left: 0, top: 0, right: 0, bottom: 0 });
  expect(widgetKernel(stage).state.layout.width).toEqual(px(200));
});

test("a surface margin moves the surface, outline and handles off the bevel", () => {
  const { handles, outline, stage, board } = setup();
  board.surfaceMargin(10);
  expect(widgetKernel(stage).state.layout.left).toEqual(px(10));
  expect(widgetKernel(stage).state.layout.top).toEqual(px(10));
  expect(widgetKernel(outline).state.layout.left).toEqual(px(10));
  expect(widgetKernel(handles[2]).state.layout.left).toEqual(px(10 + 200 - 4));
  expect(widgetKernel(handles[2]).state.layout.top).toEqual(px(10 + 100 - 4));
});

test("the scroll extent leaves the margin after the surface too, handles or not", () => {
  const { extent, size, board } = setup();
  const box = () => [
    widgetKernel(extent).state.layout.left,
    widgetKernel(extent).state.layout.top,
    widgetKernel(extent).state.layout.width,
    widgetKernel(extent).state.layout.height,
  ];
  // 1 + 200 + 1 by 1 + 100 + 1, from the backdrop's corner.
  expect(box()).toEqual([px(0), px(0), px(202), px(102)]);
  expect(widgetKernel(extent).state.paint.pointerEvents).toBe("none");
  board.surfaceMargin(10).surfaceInsets({ left: 1, top: 21, right: 1, bottom: 1 });
  expect(box()).toEqual([px(0), px(0), px(10 + 202 + 10), px(10 + 122 + 10)]);
  size.set({ width: 900, height: 700 });
  expect(box()).toEqual([px(0), px(0), px(10 + 902 + 10), px(10 + 722 + 10)]);
  board.noResize();
  expect(board.childNodes).toContain(extent);
  expect(box()).toEqual([px(0), px(0), px(922), px(742)]);
});

test("hovering near handles caches stage geometry across pointer moves and refreshes after leave or scroll", () => {
  const { board, handles, renderer } = setup();
  const stageRect = { left: 100, top: 50, right: 300, bottom: 150, width: 200, height: 100 };
  const origCommand = renderer.command.bind(renderer);
  let measures = 0;
  renderer.command = (tree, cmd) => {
    if (cmd.type === "measure") {
      measures++;
      return { type: "rect", rect: stageRect };
    }
    return origCommand(tree, cmd);
  };
  const emitMove = (x: number, y: number, phase: "move" | "leave" = "move") => {
    renderer.emit({
      type: "pointer",
      id: board.id,
      phase,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 0,
      clientX: x,
      clientY: y,
      pressure: 0,
      bounds: stageRect,
      modifiers: { ctrl: false, meta: false, shift: false, alt: false },
    });
  };

  // Three consecutive moves should trigger only ONE measure of the stage.
  emitMove(110, 60); // far from all handles
  emitMove(300, 100); // near right handle (100+200, 50+50)
  emitMove(300, 150); // near corner handle (100+200, 50+100)
  expect(measures).toBe(1);
  expect(widgetKernel(handles[2]).state.paint.opacity).toBe(1);

  // Leave hides all handles and clears cache; next move refreshes once.
  emitMove(0, 0, "leave");
  expect(widgetKernel(handles[2]).state.paint.opacity).toBe(0);
  emitMove(200, 150); // near bottom handle (100+100, 50+100)
  expect(measures).toBe(2);
  expect(widgetKernel(handles[1]).state.paint.opacity).toBe(1);

  // Scroll clears cache; next move refreshes once.
  renderer.emit({ type: "scroll", id: board.id, scrollLeft: 0, scrollTop: 10 });
  emitMove(200, 150);
  expect(measures).toBe(3);
});
