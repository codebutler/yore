import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { optionalTestKernel } from "../test-widget-node.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { test, expect } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../widget-kernel.ts";
import { signal } from "../../../std/signal.ts";
import { Color } from "../../../std/color.ts";
import { SlideObjectView } from "./slide-object-view.ts";
import { SlidePaintLayer } from "./slide-paint-layer.ts";
import type { SlideObject } from "../slide-document.ts";

const base = { x: 0, y: 0, width: 80, height: 30 };

function kindsOf(object: SlideObject): string[] {
  return widgetKernel(new SlideObjectView(object))
    .snapshot()
    .children.map((child) => child.kind);
}

test("each Slide object is an ordinary toolkit widget, not a renderer kind", () => {
  expect(kindsOf({ ...base, id: "t", kind: "text", text: "Hi" })).toEqual(["box"]);
  expect(kindsOf({ ...base, id: "b", kind: "button", label: "Go" })).toEqual(["button"]);
  expect(
    kindsOf({ ...base, id: "i", kind: "image", src: "data:image/png;base64,AA==", alt: "" }),
  ).toEqual(["image"]);
  expect(
    kindsOf({
      ...base,
      id: "s",
      kind: "shape",
      shape: "rect",
      stroke: "accent",
      strokeWidth: 2,
      fill: "none",
    }),
  ).toEqual(["vector-canvas"]);
});

test("a text object shows a styled paragraph per line", () => {
  const view = new SlideObjectView({
    ...base,
    id: "t",
    kind: "text",
    text: "Hello\n\nworld",
    runs: [{ text: "Hello", bold: true }, { text: "\n\nworld" }],
  });
  const [box] = widgetKernel(view).snapshot().children;
  expect(box.children.map((line) => line.state.content.text)).toEqual(["Hello", "\u00a0", "world"]);
  expect(box.children[0].state.content.styledText).toBeDefined();
});

test("a shape keeps a theme colour live in its vector scene", () => {
  const [canvas] = widgetKernel(
    new SlideObjectView({
      ...base,
      id: "s",
      kind: "shape",
      shape: "ellipse",
      stroke: "accent",
      strokeWidth: 4,
      fill: "#336699",
    }),
  ).snapshot().children;
  const node = canvas.state.content.vectorCanvas?.content.at(0);
  expect(node).toMatchObject({ kind: "ellipse", cx: 40, cy: 15, radiusX: 38, radiusY: 13 });
  expect(node && "stroke" in node && node.stroke?.color.isTheme).toBe(true);
});

test("only a text object edits; leaving the edit reports it and shows the text again", () => {
  const text = { ...base, id: "t", kind: "text" as const, text: "Hi" };
  const editing = signal(false);
  const edits: string[] = [];
  const view = new SlideObjectView(text).bindEditing(editing).onTextEdit((edit) => {
    edits.push(`${edit.id}:${edit.text}`);
  });
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(view).mount(renderer, "test");
  editing.set(true);
  const editor = widgetKernel(view).snapshot().children[0];
  expect(editor.kind).toBe("rich-text-editor");
  expect(editor.state.content.richTextProfile).toBe("text-box");
  editing.set(false);
  // Leaving immediately precedes the asynchronous presentation barrier:
  // the unchanged edit still arrives before the setter returns.
  expect(edits).toEqual(["t:Hi"]);
  expect(
    widgetKernel(view)
      .snapshot()
      .children.map((child) => child.kind),
  ).toEqual(["box"]);
  editing.set(true);
  mounted.dispose();
  expect(edits).toEqual(["t:Hi", "t:Hi"]);

  const button = new SlideObjectView({ ...base, id: "b", kind: "button", label: "Go" }).editing(
    true,
  );
  expect(
    widgetKernel(button)
      .snapshot()
      .children.map((child) => child.kind),
  ).toEqual(["button"]);
});

test("the text box's format buttons leave the focus in the editor", () => {
  const text = { ...base, id: "t", kind: "text" as const, text: "Hi" };
  const view = new SlideObjectView(text).editing(true);
  const mounted = widgetKernel(view).mount(new RecordingRenderer(), "test");
  const all = (node: WidgetNode): WidgetNode[] => [node, ...node.childNodes.flatMap(all)];
  const buttons = all(view).filter(
    (node) => widgetKernel(node).state.control.buttonType !== undefined,
  );
  expect(buttons.map((b) => widgetKernel(b).state.semantics.label)).toEqual([
    "Bold",
    "Italic",
    "Underline",
  ]);
  for (const button of buttons) expect(widgetKernel(button).state.control.pressFocus).toBe("keep");
  mounted.dispose();
});

test("a mounted Slide text box becomes ready after the recording renderer presents it", async () => {
  const renderer = new RecordingRenderer();
  const view = new SlideObjectView({ ...base, id: "t", kind: "text", text: "Hi" });
  const mounted = widgetKernel(view).mount(renderer, "test");
  view.editing(true);
  await Bun.sleep(0);

  const editor = requiredFixtureValue(
    widgetKernel(view)
      .snapshot()
      .children.find((child) => child.kind === "rich-text-editor"),
    'a mounted Slide text box becomes ready after the recording renderer presents it requires widgetKernel(view).snapshot().children.find((child) => child.kind === "rich-text-editor")',
  );
  expect(editor.state.content.richTextHtml).toBe("<p>Hi</p>");
  const all = (node: WidgetNode): WidgetNode[] => [node, ...node.childNodes.flatMap(all)];
  const bold = requiredFixtureValue(
    all(view).find((node) => widgetKernel(node).state.semantics.label === "Bold"),
    'a mounted Slide text box becomes ready after the recording renderer presents it requires all(view).find((node) => widgetKernel(node).state.semantics.label === "Bold")',
  );
  renderer.emit({
    type: "press",
    id: bold.id,
    button: 0,
    clientX: 5,
    clientY: 5,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
    modifiers: { shift: false, ctrl: false, alt: false, meta: false },
  });
  expect(renderer.commands).toContainEqual({
    type: "rich-text",
    id: editor.id,
    action: { type: "format", command: "bold" },
  });
  mounted.dispose();
});

test("a Slide text box waits for its first rich presentation before taking focus", async () => {
  let admit!: (html: string) => void;
  const admitted = new Promise<string>((resolve) => (admit = resolve));
  class DeferredRenderer extends RecordingRenderer {
    override command(...args: Parameters<RecordingRenderer["command"]>) {
      const command = args[1];
      if (command.type === "rich-text" && command.action.type === "checkpoint-html") {
        this.commands.push(command);
        return {
          type: "rich-text" as const,
          result: { type: "string-task" as const, value: admitted },
        };
      }
      if (command.type === "rich-text" && command.action.type === "read-html") {
        return {
          type: "rich-text" as const,
          result: { type: "string" as const, value: "<p>Hi</p>" },
        };
      }
      return super.command(...args);
    }
  }
  const renderer = new DeferredRenderer();
  const view = new SlideObjectView({ ...base, id: "t", kind: "text", text: "Hi" }).editing(true);
  const mounted = widgetKernel(view).mount(renderer, "test");
  await Bun.sleep(0);
  const all = (node: WidgetNode): WidgetNode[] => [node, ...node.childNodes.flatMap(all)];
  const bold = requiredFixtureValue(
    all(view).find((node) => widgetKernel(node).state.semantics.label === "Bold"),
    'a Slide text box waits for its first rich presentation before taking focus requires all(view).find((node) => widgetKernel(node).state.semantics.label === "Bold")',
  );
  const pressBold = () =>
    renderer.emit({
      type: "press",
      id: bold.id,
      button: 0,
      clientX: 5,
      clientY: 5,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 20, bottom: 20, width: 20, height: 20 },
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
  expect(
    optionalTestKernel(all(view).find((node) => node.kind === "rich-text-editor"))?.state.content
      .richTextHtml,
  ).toBe("<p>Hi</p>");
  expect(renderer.commands.filter((command) => command.type === "rich-text")).toMatchObject([
    { action: { type: "checkpoint-html" } },
  ]);
  pressBold();
  const formats = () =>
    renderer.commands.filter(
      (command) => command.type === "rich-text" && command.action.type === "format",
    );
  expect(formats()).toHaveLength(0);
  admit("<p>Hi</p>");
  await Bun.sleep(0);
  pressBold();
  expect(formats()).toMatchObject([{ action: { command: "bold" } }]);
  mounted.dispose();
});

test("a button object reports presses", () => {
  const presses: string[] = [];
  const view = new SlideObjectView({ ...base, id: "b", kind: "button", label: "Go" }).onPress(() =>
    presses.push("b"),
  );
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(view).mount(renderer, "test");
  const bounds = { left: 0, top: 0, right: 80, bottom: 30, width: 80, height: 30 };
  renderer.emit({
    type: "press",
    id: widgetKernel(view).snapshot().children[0].id,
    button: 0,
    clientX: 5,
    clientY: 5,
    clickCount: 1,
    bounds,
    modifiers: { shift: false, ctrl: false, alt: false, meta: false },
  });
  expect(presses).toEqual(["b"]);
  mounted.dispose();
});

test("a paint layer is a pixel canvas with persistent artwork at the layer's size", () => {
  const layer = new SlidePaintLayer({
    width: 640,
    height: 400,
    active: true,
    tool: "eraser",
    color: Color.hex("#000000"),
    size: 4,
  });
  const [canvas] = widgetKernel(layer).snapshot().children;
  expect(canvas.kind).toBe("canvas");
  expect(canvas.state.content.canvasSurface).toMatchObject({
    width: 640,
    height: 400,
    fixed: true,
  });
});
