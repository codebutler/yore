import { expect, test } from "bun:test";
import { canvasBlitTarget, claimCanvasDrawing } from "../../gui/canvas-surface.ts";
import { WidgetNode } from "../../gui/widget-kernel.ts";
import { Canvas } from "../../gui/internal/widgets/canvas.ts";
import { RichTextEditor } from "../../gui/internal/widgets/rich-text-editor.ts";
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
  "pdf-pages",
  "pdf-thumbnails",
  "wasm4-console",
  "sheet",
  "slide",
  "vector-canvas",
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

test("Skia admits unclaimed canvases and fixed drawing surfaces, while rejecting other profiles", () => {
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
  for (const canvas of [blit, unfixedPixels])
    expect(admitSkiaSnapshots([canvas.snapshot()], "initial-snapshot").type).toBe("rejected");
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
