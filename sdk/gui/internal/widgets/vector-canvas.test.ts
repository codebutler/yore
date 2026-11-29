import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { VectorCanvas, vectorText } from "./vector-canvas.ts";
import { Color } from "../../../std/color.ts";
import { run } from "../../styled-text.ts";
import { recordingEnvironment } from "../../test-environment.ts";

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
  expect(widgetKernel(canvas).snapshot().state.content.vectorCanvas).toMatchObject({
    width: 320,
    height: 240,
    viewBox: { x: 10, y: 20, width: 640, height: 480 },
    appearance: "plain",
    cursor: "crosshair",
  });
  canvas.scene({ width: 100, height: 80, content: [], overlay: [] });
  expect(widgetKernel(canvas).snapshot().state.content.vectorCanvas?.width).toBe(100);
});

test("VectorCanvas routes semantic events and measure commands", () => {
  const renderer = new RecordingRenderer();
  const seen: unknown[] = [];
  const canvas = new VectorCanvas()
    .onVectorPointer((sample) => seen.push(["pointer", sample]))
    .onVectorDoubleClick((click) => seen.push(["double-click", click]))
    .onTextEdit((edit) => seen.push(["text", edit]));
  widgetKernel(canvas).mount(renderer, "canvas");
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
  renderer.emit({ type: "vector-canvas-pointer", id: canvas.id, sample });
  renderer.emit({ type: "vector-canvas-double-click", id: canvas.id, click });
  expect(seen).toEqual([
    ["pointer", sample],
    ["double-click", click],
  ]);
});

test("the text field is a TextArea over the shape, ended by Enter, Escape or a blur", () => {
  const renderer = new RecordingRenderer();
  const edits: unknown[] = [];
  const editor = { key: "t", value: "Hi", x: 20, y: 30, width: 60, height: 12, fontSize: 10 };
  const scene = {
    width: 200,
    height: 100,
    viewBox: { x: 0, y: 0, width: 100, height: 50 },
    content: [],
    overlay: [],
  };
  const canvas = new VectorCanvas({ ...scene, textEditor: editor }).onTextEdit((edit) =>
    edits.push(edit),
  );
  widgetKernel(canvas).mount(renderer, "canvas");
  // The renderer draws the scene without the field.
  expect(widgetKernel(canvas).snapshot().state.content.vectorCanvas).not.toHaveProperty(
    "textEditor",
  );
  const [field] = widgetKernel(canvas).snapshot().children;
  expect(field.kind).toBe("text-area");
  expect(field.state.control.value).toBe("Hi");
  // Scene units are scaled to the box: the viewBox is half the scene's size.
  expect(field.state.layout).toMatchObject({ position: "absolute" });
  // Its face is the bundled one the shape's CSS list names (no list: the UI's).
  expect(field.state.paint.typography?.family).toBe("ui");
  canvas.scene({ ...scene, textEditor: { ...editor, fontFamily: "'Share Tech Mono', monospace" } });
  expect(widgetKernel(canvas).snapshot().children[0].state.paint.typography?.family).toBe(
    "technical",
  );
  canvas.scene({ ...scene, textEditor: editor });
  const key = (name: string, shift = false, id = field.id) =>
    renderer.emit({
      type: "key",
      id,
      kind: "down",
      key: name,
      code: name,
      modifiers: { shift, ctrl: false, meta: false, alt: false },
      repeat: false,
      composing: false,
    });
  expect(key("Enter", true)).not.toEqual({ type: "consume" });
  renderer.emit({ type: "input", id: field.id, value: "Hello" });
  expect(key("Enter")).toEqual({ type: "consume" });
  expect(edits).toEqual([{ key: "t", text: "Hello", reason: "enter" }]);
  expect(widgetKernel(canvas).snapshot().children).toHaveLength(0);

  // A blur before the field ever had focus (the press that opened it) is
  // not an edit; one after it is.
  canvas.scene({ ...scene, textEditor: { ...editor, key: "u" } });
  const second = widgetKernel(canvas).snapshot().children[0];
  renderer.emit({ type: "focus", id: second.id, focused: false });
  expect(edits).toHaveLength(1);
  renderer.emit({ type: "focus", id: second.id, focused: true });
  renderer.emit({ type: "focus", id: second.id, focused: false });
  expect(edits.at(-1)).toEqual({ key: "u", text: "Hi", reason: "blur" });

  // Escape cancels; closing the field from the scene reports nothing.
  canvas.scene({ ...scene, textEditor: { ...editor, key: "v" } });
  key("Escape", false, widgetKernel(canvas).snapshot().children[0].id);
  canvas.scene({ ...scene, textEditor: { ...editor, key: "w" } });
  canvas.scene(scene);
  expect(edits.map((edit) => (edit as { reason: string }).reason)).toEqual([
    "enter",
    "blur",
    "escape",
  ]);
});

test("VectorCanvas rasterizes through the renderer and exports SVG itself", async () => {
  const { renderer, environment } = recordingEnvironment();
  const canvas = new VectorCanvas({
    width: 10,
    height: 10,
    overlay: [{ kind: "rectangle", x: 0, y: 0, width: 1, height: 1 }],
    content: [
      {
        kind: "rectangle",
        x: 1,
        y: 2,
        width: 3,
        height: 4,
        paint: { type: "solid", color: Color.accent },
      },
    ],
  });
  widgetKernel(canvas).mount(renderer, "canvas", environment);
  renderer.commandResults.push({
    type: "vector-canvas-png",
    bytes: Promise.resolve(new Uint8Array([0])),
  });
  expect(await canvas.exportPng({ scale: 2, region: { x: 1, y: 2, width: 3, height: 4 } })).toEqual(
    new Uint8Array([0]),
  );
  expect(
    renderer.commands.map((command) => {
      if (command.type !== "vector-canvas") throw new Error("Expected vector canvas command");
      return command.action;
    }),
  ).toEqual([{ type: "rasterize", scale: 2, region: { x: 1, y: 2, width: 3, height: 4 } }]);
  // The SVG is the shared encoder's, not a renderer command; the overlay is
  // never written.
  const svg = canvas.exportSvg();
  expect(svg).toContain('<rect x="1" y="2" width="3" height="4" fill="rgb(');
  expect(svg.match(/<rect /g)?.length).toBe(1);
  expect(renderer.commands).toHaveLength(1);
});

test("vectorText lowers runs; the scene refuses styling it cannot draw", () => {
  const words = vectorText(["Big ", run("news").bold().underline()]);
  expect(words.value).toBe("Big news");
  expect(words.styled?.ranges).toEqual([
    { start: 4, end: 8, format: { weight: "bold", underline: true } },
  ]);
  expect(vectorText("plain")).toEqual({ value: "plain" });
  expect(() => vectorText(run("go").link("https://example.invalid"))).toThrow("links");
  const text = { kind: "text" as const, x: 0, y: 0, fontFamily: "serif", fontSize: 10 };
  expect(
    () => new VectorCanvas({ width: 1, height: 1, overlay: [], content: [{ ...text, ...words }] }),
  ).not.toThrow();
  expect(
    () =>
      new VectorCanvas({
        width: 1,
        height: 1,
        overlay: [],
        content: [{ ...text, value: "Other", styled: words.styled }],
      }),
  ).toThrow("must style its value");
});
