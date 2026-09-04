import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { VectorCanvas } from "./vector-canvas.ts";
import { sanitizeVectorCanvasAttributes } from "../../platform/vector-canvas-surface.ts";

test("VectorCanvas stores closed SVG scene values", () => {
  const canvas = new VectorCanvas({
    width: 320,
    height: 240,
    viewBox: { x: 10, y: 20, width: 640, height: 480 },
    appearance: "plain",
    cursor: "crosshair",
    content: [
      { tag: "rect", key: "shape", attrs: { x: 4, y: 8, width: 20, height: 10, fill: "red" } },
      { tag: "text", text: "hello" },
    ],
    overlay: [{ tag: "circle", key: "handle", hit: { key: "handle", kind: "handle" } }],
  });
  expect(canvas.snapshot().state.content.vectorCanvas).toMatchObject({
    width: 320,
    height: 240,
    viewBox: { x: 10, y: 20, width: 640, height: 480 },
    appearance: "plain",
    cursor: "crosshair",
  });
  canvas.scene({ width: 100, height: 80, content: [], overlay: [] });
  expect(canvas.snapshot().state.content.vectorCanvas?.width).toBe(100);
});

test("VectorCanvas routes semantic events and measure commands", () => {
  const renderer = new RecordingRenderer();
  const seen: unknown[] = [];
  const canvas = new VectorCanvas()
    .onVectorPointer((sample) => seen.push(["pointer", sample]))
    .onVectorDoubleClick((click) => seen.push(["double-click", click]))
    .onTextEdit((edit) => seen.push(["text", edit]));
  canvas.mount(renderer, "canvas");
  canvas.focus();
  expect(renderer.commands).toEqual([
    { type: "vector-canvas", id: canvas.id, action: { type: "focus" } },
  ]);
  const sample = {
    phase: "down" as const,
    x: 4,
    y: 5,
    pointerId: 1,
    pointerType: "mouse" as const,
    button: 0,
    buttons: 1,
    pressure: 0.5,
    modifiers: { shift: true, alt: false, ctrl: false, meta: false },
    hit: { key: "node", kind: "control" as const, hpt: { index: 2, which: 1 as const } },
  };
  const click = {
    x: 4,
    y: 5,
    button: 0,
    modifiers: sample.modifiers,
    hit: sample.hit,
  };
  const edit = { key: "title", text: "Updated", reason: "enter" as const };
  renderer.emit({ type: "vector-canvas-pointer", id: canvas.id, sample });
  renderer.emit({ type: "vector-canvas-double-click", id: canvas.id, click });
  renderer.emit({ type: "vector-canvas-text-edit", id: canvas.id, edit });
  expect(seen).toEqual([
    ["pointer", sample],
    ["double-click", click],
    ["text", edit],
  ]);
});

test("VectorCanvas sanitizes external resources while preserving local SVG values", () => {
  expect(
    sanitizeVectorCanvasAttributes({
      fill: "url(https://evil.invalid/p.svg)",
      stroke: "url(#local-filter)",
      href: "https://evil.invalid/image.png",
      "stop-color": "#fff",
    }),
  ).toEqual({ stroke: "url(#local-filter)", "stop-color": "#fff" });
});
