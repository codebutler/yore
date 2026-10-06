import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RichEditingController } from "../../../gui/internal/rich-text/controller.ts";
import { singleFaceFontAssets } from "../../font-assets.ts";
import { richBlockFlow } from "../../renderer/rich-block-flow.ts";
import { RichDocumentSource } from "../../renderer/rich-document-source.ts";
import { SkiaRichDocument } from "../../renderer/skia-rich-document.ts";
import { SkiaRichPresentation } from "../../renderer/skia-rich-presentation.ts";
import { SkiaText } from "../../renderer/skia-text.ts";
import { createNativeSkia } from "./ffi.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;

// Actual Bun editing worker and native Skia shapes, driven by synthetic
// commands. This is not mounted Page or physical keyboard/IME acceptance.
nativeTest(
  "rich worker accepts native empty-paragraph navigation before typing and undo",
  async () => {
    const owner = createNativeSkia(library!);
    const face = new Uint8Array(
      readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
    ).buffer;
    const text = new SkiaText(owner.kit, singleFaceFontAssets({ ui: face }));
    let layout: SkiaRichDocument | undefined;
    const presentation = new SkiaRichPresentation(async (value, signal) => {
      const source = new RichDocumentSource(
        richBlockFlow(value.root, () => false),
        () => false,
      );
      layout = await SkiaRichDocument.prepare(
        text,
        source.paragraphs.map(({ source }) => ({
          source: source.text,
          hardBreaks: source.hardBreaks,
          style: { family: "ui", size: 20 } as const,
          color: owner.kit.BLACK,
          ranges: [],
          whitespace: "normal" as const,
          gapBefore: 8,
          insetLeft: 4,
          insetRight: 4,
        })),
        200,
        null,
        signal,
        source,
      );
      return layout;
    });
    const controller = new RichEditingController(
      () => false,
      (value, signal) => presentation.prepare(value, signal),
    );
    const original = "<P>alpha</P><p></p><p>beta</p>";
    try {
      await controller.open(original);
      const selected = await controller.selectFromHost(async (value) => {
        expect(presentation.view?.revision).toBe(value.state.revision);
        const point = layout!.treeVertical(value.selection.focus, 1).point;
        expect(point).toEqual({ path: [1], offset: 0 });
        return { anchor: point, focus: point };
      });
      expect(selected.current.source).toBe(original);
      expect(selected.history.undo).toEqual([]);
      const typed = controller.input({ type: "insert-text", text: "middle" });
      const checkpoint = controller.flush();
      expect(checkpoint).toBe(typed);
      const edited = await checkpoint;
      expect(edited.current.html).toBe("<p>alpha</p><p>middle</p><p>beta</p>");
      expect(presentation.view?.revision).toBe(edited.state.revision);
      expect(presentation.view?.selection).toEqual(edited.selection);
      const undone = await controller.input({ type: "undo" });
      expect(undone.current.source).toBe(original);
      expect(presentation.view?.selection).toEqual(undone.selection);
      const redo = await controller.input({ type: "redo" });
      expect(redo.current.html).toBe(edited.current.html);
      const retired = layout!;
      const disposal = controller.dispose();
      expect(controller.dispose()).toBe(disposal);
      await disposal;
      expect(presentation.view).toBeNull();
      expect(() => retired.treeCaret(redo.selection.focus)).toThrow("retired");
    } finally {
      await controller.dispose();
      await presentation.dispose();
      await text.layoutsSettled();
      text.dispose();
      expect(owner.resources).toBe(0);
      owner.dispose();
    }
  },
);
