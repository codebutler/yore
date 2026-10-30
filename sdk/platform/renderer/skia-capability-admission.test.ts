import { expect, test } from "bun:test";
import { canvasBlitTarget, claimCanvasDrawing } from "../../gui/canvas-surface.ts";
import { WidgetNode } from "../../gui/widget-kernel.ts";
import { Canvas } from "../../gui/internal/widgets/canvas.ts";
import { EngineSurface } from "../../gui/internal/widgets/engine-surface.ts";
import { Input } from "../../gui/internal/widgets/input.ts";
import { RichTextEditor } from "../../gui/internal/widgets/rich-text-editor.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { VectorCanvas } from "../../gui/internal/widgets/vector-canvas.ts";
import { Slide } from "../../gui/internal/widgets/slide.ts";
import { SlideObjectView } from "../../gui/internal/widgets/slide-object-view.ts";
import { SlidePaintLayer } from "../../gui/internal/widgets/slide-paint-layer.ts";
import { Color } from "../../std/color.ts";
import { admitSkiaSnapshots, type SkiaUnsupportedDomainKind } from "./skia-capability-admission.ts";

const unsupportedKinds = [
  "canvas",
  "rich-text-editor",
  "code-editor",
  "media-player",
] as const satisfies readonly SkiaUnsupportedDomainKind[];

test("Skia domain admission is a pure deterministic snapshot check", () => {
  const first = new WidgetNode("code-editor");
  const second = new WidgetNode("media-player");
  const root = new WidgetNode("column")
    .append(new WidgetNode("button"))
    .append(new WidgetNode("row").append(first).append(second));
  const snapshot = root.snapshot();
  const before = structuredClone(snapshot);

  expect(admitSkiaSnapshots([snapshot], "inserted-subtree")).toEqual({
    type: "rejected",
    issue: {
      type: "unsupported-renderer-capability",
      renderer: "skia",
      phase: "inserted-subtree",
      widget: { id: first.id, kind: "code-editor" },
      operation: { type: "realize-widget", kind: "code-editor" },
      required: "code-editor-surface",
      owner: "native-editor:code",
    },
  });
  expect(snapshot).toEqual(before);
  expect(admitSkiaSnapshots([new WidgetNode("grid").snapshot()], "initial-snapshot")).toEqual({
    type: "admitted-for-current-checks",
  });
});

test("every bounded unsupported domain kind has a closed disposition", () => {
  for (const kind of unsupportedKinds) {
    const node = new WidgetNode(kind);
    const result = admitSkiaSnapshots([node.snapshot()], "initial-snapshot");
    expect(result.type).toBe("rejected");
    if (result.type === "rejected") expect(result.issue.widget).toEqual({ id: node.id, kind });
  }
});

test("Skia names native date and time editing it cannot realize", () => {
  for (const type of ["date", "time"] as const) {
    const field = new Input().type(type);
    const result = admitSkiaSnapshots([field.snapshot()], "initial-snapshot");
    expect(result).toMatchObject({
      type: "rejected",
      issue: {
        widget: { id: field.id, kind: "text-field" },
        required: `${type}-field-editing`,
        owner: "shared-editor:structured-input",
      },
    });
    field.dispose();
  }
  for (const type of ["text", "url", "number", "password"] as const) {
    const field = new Input().type(type);
    expect(admitSkiaSnapshots([field.snapshot()], "initial-snapshot").type).toBe(
      "admitted-for-current-checks",
    );
    field.dispose();
  }
});

test("Skia admits an engine surface: its engine draws on an ordinary Canvas", () => {
  const surface = new EngineSurface("gecko");
  expect(admitSkiaSnapshots([surface.snapshot()], "initial-snapshot").type).toBe(
    "admitted-for-current-checks",
  );
  surface.dispose();
});

test("Skia admits unclaimed, blit and fixed drawing canvases", () => {
  const pixels = claimCanvasDrawing(new Canvas().backing(8, 6));
  expect(admitSkiaSnapshots([pixels.snapshot()], "initial-snapshot")).toEqual({
    type: "admitted-for-current-checks",
  });

  const unclaimed = new Canvas();
  const blit = new Canvas();
  canvasBlitTarget(blit);
  const unfixedPixels = claimCanvasDrawing(new Canvas());
  expect(admitSkiaSnapshots([unclaimed.snapshot()], "initial-snapshot").type).toBe(
    "admitted-for-current-checks",
  );
  expect(admitSkiaSnapshots([blit.snapshot()], "initial-snapshot").type).toBe(
    "admitted-for-current-checks",
  );
  expect(admitSkiaSnapshots([unfixedPixels.snapshot()], "initial-snapshot").type).toBe("rejected");
});

test("Skia admits a word-processor rich-text editor; its layout refuses documents itself", () => {
  const editor = new RichTextEditor("word-processor");
  expect(admitSkiaSnapshots([editor.snapshot()], "initial-snapshot")).toEqual({
    type: "admitted-for-current-checks",
  });
  // A rich-text editor with no profile has nothing the native layout realizes.
  const bare = new WidgetNode("rich-text-editor");
  const result = admitSkiaSnapshots([bare.snapshot()], "inserted-subtree");
  expect(result.type === "rejected" && result.issue.required).toBe("rich-text-surface");
});

test("Slide composes admitted widgets: its objects, paint layers and player all paint", () => {
  const base = { x: 0, y: 0, width: 120, height: 40 };
  const objects = [
    { ...base, id: "t", kind: "text" as const, text: "Hi", runs: [{ text: "Hi", bold: true }] },
    { ...base, id: "b", kind: "button" as const, label: "Go" },
    { ...base, id: "i", kind: "image" as const, src: "data:image/png;base64,AA==", alt: "" },
    {
      ...base,
      id: "s",
      kind: "shape" as const,
      shape: "ellipse" as const,
      stroke: "accent",
      strokeWidth: 2,
      fill: "none",
    },
  ];
  const document = {
    version: 1,
    width: 320,
    height: 200,
    backgrounds: [{ id: "bg", paint: "data:image/png;base64,AA==", objects }],
    cards: [{ id: "c", backgroundId: "bg", transition: "none", objects }],
  };
  const views = [
    ...objects.map((object) => widgetKernel(new SlideObjectView(object)).snapshot()),
    widgetKernel(
      new SlidePaintLayer({
        width: 320,
        height: 200,
        active: true,
        tool: "pencil",
        color: Color.hex("#000000"),
        size: 1,
      }),
    ).snapshot(),
    widgetKernel(new Slide(document).mode("present")).snapshot(),
  ];
  expect(admitSkiaSnapshots(views, "initial-snapshot")).toEqual({
    type: "admitted-for-current-checks",
  });
});

// A camera is no widget (#1803): Cam reads frames from the camera service and
// paints them as a picture, which Skia draws like any other.
test("a media player is refused at admission, named as the media surface it needs", () => {
  const player = admitSkiaSnapshots(
    [new WidgetNode("media-player").snapshot()],
    "initial-snapshot",
  );
  expect(player.type === "rejected" && player.issue.required).toBe("media-player-surface");
});

test("Skia admits a VectorCanvas: it draws the scene itself", () => {
  const canvas = new VectorCanvas({ width: 10, height: 10, content: [], overlay: [] });
  expect(admitSkiaSnapshots([canvas.snapshot()], "initial-snapshot")).toEqual({
    type: "admitted-for-current-checks",
  });
});
