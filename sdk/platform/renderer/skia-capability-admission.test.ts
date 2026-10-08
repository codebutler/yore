import { expect, test } from "bun:test";
import { canvasBlitTarget, claimCanvasSkia } from "../../gui/canvas-surface.ts";
import { WidgetNode } from "../../gui/widget-kernel.ts";
import { Canvas } from "../../gui/internal/widgets/canvas.ts";
import { RichTextEditor } from "../../gui/internal/widgets/rich-text-editor.ts";
import { CameraSource } from "../../gui/internal/widgets/camera-source.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { VectorCanvas } from "../../gui/internal/widgets/vector-canvas.ts";
import { admitSkiaSnapshots, type SkiaUnsupportedDomainKind } from "./skia-capability-admission.ts";

const unsupportedKinds = [
  "assistant-character",
  "canvas",
  "rich-text-editor",
  "code-editor",
  "media-player",
  "web-view",
  "engine-surface",
  "terminal-surface",
  "flash-console",
  "wasm4-console",
  "slide",
  "slide-object",
  "slide-paint-layer",
] as const satisfies readonly SkiaUnsupportedDomainKind[];

test("Skia domain admission is a pure deterministic snapshot check", () => {
  const first = new WidgetNode("code-editor");
  const second = new WidgetNode("web-view");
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

test("Skia admits unclaimed, blit and fixed Skia canvases", () => {
  const pixels = claimCanvasSkia(new Canvas().backing(8, 6));
  expect(admitSkiaSnapshots([pixels.snapshot()], "initial-snapshot")).toEqual({
    type: "admitted-for-current-checks",
  });

  const unclaimed = new Canvas();
  const blit = new Canvas();
  canvasBlitTarget(blit);
  const unfixedPixels = claimCanvasSkia(new Canvas());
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

test("Slide's author objects are refused rather than admitted and never painted", () => {
  for (const kind of ["slide-object", "slide-paint-layer"] as const) {
    const node = new WidgetNode(kind);
    const result = admitSkiaSnapshots(
      [new WidgetNode("column").append(node).snapshot()],
      "inserted-subtree",
    );
    expect(result.type === "rejected" && result.issue).toEqual({
      type: "unsupported-renderer-capability",
      renderer: "skia",
      phase: "inserted-subtree",
      widget: { id: node.id, kind },
      operation: { type: "realize-widget", kind },
      required: "slide-surface",
      owner: "native-editor:slide",
    });
  }
});

test("a CameraSource is refused at admission, named as the camera it needs", () => {
  const camera = new CameraSource();
  const result = admitSkiaSnapshots([widgetKernel(camera).snapshot()], "initial-snapshot");
  expect(result.type).toBe("rejected");
  if (result.type !== "rejected") return;
  expect(result.issue.widget.kind).toBe("media-player");
  expect(result.issue.required).toBe("camera-surface");
  expect(result.issue.owner).toBe("native-runtime:camera");
  // An ordinary media player still names the media surface.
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
