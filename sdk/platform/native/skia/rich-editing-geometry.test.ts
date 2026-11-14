import { requiredProperty as requiredFixtureProperty } from "../../../std/testing/required.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { RichEditingController } from "../../../gui/internal/rich-text/controller.ts";
import { singleFaceFontAssets } from "../../font-assets.ts";
import { richBlockFlow } from "../../renderer/rich-block-flow.ts";
import { RichDocumentSource } from "../../renderer/rich-document-source.ts";
import { SkiaRichDocument } from "../../renderer/skia-rich-document.ts";
import { SkiaRichPresentation } from "../../renderer/skia-rich-presentation.ts";
import { SkiaRichSurface } from "../../renderer/skia-rich-surface.ts";
import { prepareSkiaRichProfile } from "../../renderer/skia-rich-profile.ts";
import { SkiaText } from "../../renderer/skia-text.ts";
import { createNativeSkia } from "./ffi.ts";
import { UiEnvironment } from "../../ui-environment.ts";
import { UiKeyboard } from "../../ui-keyboard.ts";
import { ManualUiScheduler } from "../../ui-scheduler.ts";
import { themePalette } from "../../theme-palette.ts";
import { RecordingRenderer } from "../../../gui/widget-kernel.ts";
import { RichTextEditor } from "../../../gui/internal/widgets/rich-text-editor.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const nativeTest = library ? test : test.skip;

nativeTest(
  "native rich surface paints clipped selection and retains pointer geometry across reflow",
  async () => {
    const native = createNativeSkia(
      requireFixture(library, "rich-editing-geometry.test.ts:26: expected library"),
      undefined,
      { systemFontFallback: true },
    );
    const face = new Uint8Array(
      readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
    ).buffer;
    const text = new SkiaText(native.kit, singleFaceFontAssets({ ui: face }));
    const renderer = new RecordingRenderer();
    const keyboard = new UiKeyboard(),
      scheduler = new ManualUiScheduler();
    const environment = new UiEnvironment(
      {
        geometry: { read: () => ({ width: 240, height: 80, scale: 1 }), subscribe: () => () => {} },
        preferences: {
          read: () => ({
            palette: themePalette("light"),
            colorScheme: "light",
            reducedMotion: true,
          }),
          subscribe: () => () => {},
        },
        keyboard,
        scheduler,
        assets: { read: () => fixturePromise(() => new Uint8Array()) },
        fonts: { ready: async () => {} },
        links: { open: () => {} },
      },
      (root, owner, options) => root.mount(renderer, "native-rich-surface-test", owner, options),
      () => {
        keyboard.dispose();
        scheduler.dispose();
      },
    );
    const editor = new RichTextEditor("word-processor");
    environment.mount(editor);
    let layout!: SkiaRichDocument;
    let invalidations = 0;
    let afterSelection: (() => Promise<void>) | undefined;
    const viewport = { left: 20, top: 15, width: 200, height: 45, right: 220, bottom: 60 };
    const surface = new SkiaRichSurface(
      native.kit,
      viewport,
      (prepare) => {
        const host = requiredFixtureProperty(
          renderer.mounts[0].inputs,
          "attachRichEditing",
          "Missing test capability: attachRichEditing",
        ).attachRichEditing(editor.id, prepare);
        return {
          ...host,
          get presented() {
            return host.presented;
          },
          async selectFromHost(resolve) {
            const snapshot = await host.selectFromHost(resolve);
            await afterSelection?.();
            return snapshot;
          },
        };
      },
      async (value, width, signal) => {
        layout = await prepareSkiaRichProfile(
          text,
          value.root,
          width,
          {
            color: (value) =>
              "rgb" in value ? native.kit.Color(...value.rgb, value.opacity) : native.kit.BLACK,
            icon: () => {
              throw new Error("Unexpected profile icon");
            },
          },
          signal,
        );
        return layout;
      },
      () => {
        invalidations++;
      },
    );
    const raster = requireFixture(
      native.kit.MakeSurface(240, 80),
      "rich-editing-geometry.test.ts:100: expected native.kit.MakeSurface(240, 80)",
    );
    try {
      const original =
        '<p>alpha <b>beta</b> <em>gamma</em></p><p><span style="color:rgb(10,60,180);font-size:20px">delta</span></p><p>last</p>';
      await surface.open(original);
      // Profile padding plus 21px / 30px / 21px CSS line boxes. The larger
      // inline span expands its paragraph without changing adjacent rows.
      expect(layout.height).toBeCloseTo(16 + 21 + 30 + 21 + 16, 3);
      const initialCaret = surface.caret();
      // The line starts at the content edge, as Chromium's does (the shared
      // SkParagraph patch drops TextLine's half letter-spacing shift).
      expect(initialCaret.left).toBeCloseTo(viewport.left + 20, 4);
      expect(initialCaret.top).toBeGreaterThanOrEqual(viewport.top);
      const point = { path: [0, 0], offset: 3 };
      const local = layout.treeCaret(point);
      await surface.selectAt(
        viewport.left + local.left,
        viewport.top + local.top + local.height / 2,
        true,
      );
      expect(
        requireFixture(
          surface.owner.presented,
          "rich-editing-geometry.test.ts:120: expected surface.owner.presented",
        ).selection.focus,
      ).toEqual(point);
      expect(
        requireFixture(
          surface.owner.presented,
          "rich-editing-geometry.test.ts:121: expected surface.owner.presented",
        ).history.undo,
      ).toEqual([]);
      const canvas = raster.getCanvas();
      canvas.clear(native.kit.WHITE);
      surface.draw(canvas, native.kit.BLACK, native.kit.Color(255, 0, 0), true);
      const pixels = requireFixture(
        canvas.readPixels(0, 0, {
          width: 240,
          height: 80,
          colorType: native.kit.ColorType.RGBA_8888,
          alphaType: native.kit.AlphaType.Unpremul,
          colorSpace: native.kit.ColorSpace.SRGB,
        }),
        "rich-editing-geometry.test.ts:125: expected canvas.readPixels(0, 0, { width: 240, height: 80, colorType: native.kit.ColorType.RGBA_8888, alphaType: native.kit.AlphaType.Unpremul, colorSpace: nat",
      );
      let red = 0,
        outside = 0;
      for (let y = 0; y < 80; y++)
        for (let x = 0; x < 240; x++) {
          const offset = (y * 240 + x) * 4;
          if (pixels[offset] === 255 && pixels[offset + 1] === 0 && pixels[offset + 2] === 0) red++;
          if (
            (x < 20 || x >= 220 || y < 15 || y >= 60) &&
            (pixels[offset] !== 255 || pixels[offset + 1] !== 255 || pixels[offset + 2] !== 255)
          )
            outside++;
        }
      expect(red).toBeGreaterThan(0);
      expect(outside).toBe(0);
      // Input geometry captured before a resize must not select a different row.
      const stale = surface.selectAt(initialCaret.left, initialCaret.top);
      const resize = surface.setViewport({ ...viewport, width: 100, right: 120 });
      void resize.catch(() => {});
      {
        expect(stale).rejects.toThrow("geometry is stale");
        await Promise.resolve();
      }
      await resize;
      expect(
        requireFixture(
          surface.owner.presented,
          "rich-editing-geometry.test.ts:152: expected surface.owner.presented",
        ).current.source,
      ).toBe(original);
      expect(
        requireFixture(
          surface.owner.presented,
          "rich-editing-geometry.test.ts:153: expected surface.owner.presented",
        ).history.undo,
      ).toEqual([]);
      await surface.moveBoundary("document", -1);
      const firstTop = layout.treeCaret({ path: [0, 0], offset: 0 }).top;
      // Queue both without awaiting: Down must observe the soft-wrap affinity
      // installed by End, rather than moving from the next row's leading edge.
      const lineEnd = surface.moveBoundary("line", 1);
      const nextRow = surface.moveVertical(1);
      const endReceipt = await lineEnd;
      const rowReceipt = await nextRow;
      expect(layout.treeCaret(endReceipt.snapshot.selection.focus, endReceipt.affinity).top).toBe(
        firstTop,
      );
      expect(
        layout.treeCaret(rowReceipt.snapshot.selection.focus, rowReceipt.affinity).top,
      ).toBeCloseTo(firstTop + 21, 3);
      const caret = surface.caret();
      expect(caret.left).toBeGreaterThanOrEqual(20);
      expect(caret.right).toBeLessThanOrEqual(120);
      expect(invalidations).toBeGreaterThan(2);
      surface.scrollBy(0, 1000);
      const last = await surface.selectAt(24, 59);
      expect(last.selection.focus.path).toEqual([2, 0]);
      editor.setEditable(false);
      await surface.owner.refreshPresentation();
      {
        expect(surface.owner.input({ type: "insert-text", text: "forbidden" })).rejects.toThrow(
          "read only",
        );
        await Promise.resolve();
      }
      const up = await surface.moveVertical(-1, true);
      expect(up.snapshot.selection.anchor).toEqual(last.selection.anchor);
      expect(up.snapshot.selection.focus.path[0]).toBe(1);
      const down = await surface.moveVertical(1, false, up.x, up.affinity);
      expect(down.snapshot.selection.focus.path[0]).toBe(2);
      expect(down.snapshot.selection.anchor).toEqual(down.snapshot.selection.focus);
      expect(down.snapshot.current.source).toBe(original);
      expect(down.snapshot.history.undo).toEqual([]);
      expect(surface.caret().top).toBeGreaterThanOrEqual(viewport.top);
      expect(surface.caret().bottom).toBeLessThanOrEqual(viewport.bottom);
      // A host wrapper may finish after a same-revision reflow. Its late
      // navigation completion must not overwrite the replacement caret.
      let refreshedInvalidations = 0;
      afterSelection = async () => {
        await surface.owner.refreshPresentation();
        refreshedInvalidations = invalidations;
      };
      await surface.moveVertical(-1);
      expect(invalidations).toBe(refreshedInvalidations);
      afterSelection = undefined;
      const emptySource = "<p>first</p><p></p><p>last</p>";
      await surface.owner.load(emptySource);
      expect(layout.height).toBeCloseTo(16 + 21 + 0 + 21 + 16, 3);
      const visualNext = await surface.moveVertical(1);
      expect(visualNext.snapshot.selection.focus).toEqual({ path: [2, 0], offset: 0 });
      const emptyPoint = { path: [1], offset: 0 };
      await surface.owner.selectFromHost(() =>
        fixturePromise(() => ({ anchor: emptyPoint, focus: emptyPoint })),
      );
      editor.setEditable(true);
      const filled = await surface.owner.input({ type: "insert-text", text: "middle" });
      expect(filled.current.html).toBe("<p>first</p><p>middle</p><p>last</p>");
      expect(layout.height).toBeCloseTo(16 + 21 + 21 + 21 + 16, 3);
      const restored = await surface.owner.input({ type: "undo" });
      expect(restored.current.source).toBe(emptySource);
      expect(layout.height).toBeCloseTo(74, 3);
      const beginning = await surface.moveBoundary("document", -1);
      expect(beginning.snapshot.selection.focus).toEqual({ path: [0, 0], offset: 0 });
      const ending = await surface.moveBoundary("document", 1, true);
      expect(ending.snapshot.selection.anchor).toEqual(beginning.snapshot.selection.focus);
      expect(ending.snapshot.selection.focus).toEqual({ path: [2, 0], offset: 4 });
      expect(ending.snapshot.current.source).toBe(emptySource);
      expect(ending.snapshot.history).toEqual(beginning.snapshot.history);
    } finally {
      environment.dispose();
      await environment.retirement.settled();
      {
        expect(surface.owner.refreshPresentation()).rejects.toThrow("retired");
        await Promise.resolve();
      }
      const disposal = surface.dispose();
      expect(surface.dispose()).toBe(disposal);
      await disposal;
      expect(() => surface.caret()).toThrow("retired");
      raster.dispose();
      await text.layoutsSettled();
      text.dispose();
      expect(native.resources).toBe(0);
      native.dispose();
    }
  },
);

// Actual Bun editing worker and native Skia shapes, driven by synthetic
// commands. This is not mounted Page or physical keyboard/IME acceptance.
nativeTest(
  "rich worker accepts native empty-paragraph navigation before typing and undo",
  async () => {
    const owner = createNativeSkia(
      requireFixture(library, "rich-editing-geometry.test.ts:243: expected library"),
    );
    const face = new Uint8Array(
      readFileSync(new URL("../../../../fonts/MonaspaceKryptonVar.woff2", import.meta.url)),
    ).buffer;
    const text = new SkiaText(owner.kit, singleFaceFontAssets({ ui: face }));
    let layout: SkiaRichDocument | undefined;
    let width = 200;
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
        width,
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
      const selected = await controller.selectFromHost((value) => {
        return fixturePromise(() => {
          expect(presentation.view?.revision).toBe(value.state.revision);
          const point = requireFixture(
            layout,
            "rich-editing-geometry.test.ts:284: expected layout",
          ).treeVertical(value.selection.focus, 1).point;
          expect(point).toEqual({ path: [1], offset: 0 });
          return { anchor: point, focus: point };
        });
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
      const wide = requireFixture(layout, "rich-editing-geometry.test.ts:302: expected layout");
      const wideHeight = wide.height;
      width = 40;
      const resized = await controller.refreshPresentation();
      expect(resized).toBe(redo);
      expect(
        requireFixture(layout, "rich-editing-geometry.test.ts:307: expected layout").height,
      ).toBeGreaterThan(wideHeight);
      expect(presentation.view?.revision).toBe(redo.state.revision);
      expect(presentation.view?.selection).toEqual(redo.selection);
      expect(() => wide.treeCaret(redo.selection.focus)).toThrow("retired");
      const retired = requireFixture(layout, "rich-editing-geometry.test.ts:311: expected layout");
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
