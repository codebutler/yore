import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { VectorCanvas } from "./vector-canvas.ts";
import { isSafeVectorCanvasImageSource } from "../../../platform/renderer/dom/vector-canvas-surface.ts";

test("VectorCanvas stores closed semantic scene values", () => {
  const canvas = new VectorCanvas({
    width: 320,
    height: 240,
    viewBox: { x: 10, y: 20, width: 640, height: 480 },
    appearance: "plain",
    cursor: "crosshair",
    content: [
      {
        kind: "rectangle",
        key: "shape",
        x: 4,
        y: 8,
        width: 20,
        height: 10,
        paint: { type: "solid", color: "red" },
      },
      { kind: "text", x: 0, y: 0, value: "hello", fontFamily: "sans-serif", fontSize: 12 },
    ],
    overlay: [
      {
        kind: "ellipse",
        cx: 2,
        cy: 2,
        radiusX: 2,
        radiusY: 2,
        key: "handle",
        hit: { key: "handle", kind: "handle" },
      },
    ],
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

test("VectorCanvas exports through renderer-owned capabilities", async () => {
  const renderer = new RecordingRenderer();
  const canvas = new VectorCanvas();
  canvas.mount(renderer, "canvas");
  renderer.commandResults.push(
    { type: "vector-canvas-svg", source: "<svg/>" },
    { type: "vector-canvas-png", dataUrl: Promise.resolve("data:image/png;base64,AA==") },
  );

  expect(canvas.exportSvg()).toBe("<svg/>");
  expect(await canvas.exportPng({ scale: 2, region: { x: 1, y: 2, width: 3, height: 4 } })).toBe(
    "data:image/png;base64,AA==",
  );
  expect(renderer.commands.map((command) => command.action)).toEqual([
    { type: "export-svg" },
    { type: "export-png", scale: 2, region: { x: 1, y: 2, width: 3, height: 4 } },
  ]);
});

test("VectorCanvas accepts only embedded image resources", () => {
  expect(isSafeVectorCanvasImageSource("https://evil.invalid/image.png")).toBe(false);
  expect(isSafeVectorCanvasImageSource("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
  expect(isSafeVectorCanvasImageSource("data:image/png;base64,iVBORw0KGgo=")).toBe(true);
});
