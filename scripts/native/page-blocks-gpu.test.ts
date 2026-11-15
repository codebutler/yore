import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { SHIFT, TEXT_INPUT, startPageJourney } from "./page-journey.ts";
import {
  PAGE_BLOCKS_FIXTURE,
  PAGE_BLOCKS_PROBES,
  PAGE_OBJECTS_FIXTURE,
  PAGE_EXPORT_FIXTURE,
  PAGE_TABLES_FIXTURE,
  PAGE_SPANS_FIXTURE,
  PAGE_SPANS_PROBES,
  PAGE_SPANS_BROWSER,
} from "../../docs/repros/page-blocks-fixture.ts";

// Page on the Skia renderer draws every block and inline mark Page makes —
// headings, alignment, nested bulleted and numbered lists, a quote, code, a
// rule, underline, strikethrough, sub/superscript, a link, a highlight and an
// indented paragraph — in light and dark, at the window geometry the browser
// half (docs/repros/page-blocks.mjs) uses, so the screenshots compare.
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const shots = process.env.YORE_NATIVE_PAGE_SCREENSHOTS;

gpu(
  "Page draws lists, quotes, code, rules and inline marks on the Skia renderer",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-blocks-gpu.test.ts:26"),
      "page-blocks-gpu",
    );
    const { read, settle, capture, mouse, key, text, pointAt } = j;
    try {
      await j.openPage("/Home/Documents/Blocks.page", PAGE_BLOCKS_FIXTURE);
      const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
      const { getWindowInstance } =
        await import("../../sdk/system/windows/internal/window-instance.ts");
      const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
      const page = getAllInstanceWindows("page")
        .map((win) => getWindowInstance(win, pageWindowInstanceKey))
        .find(Boolean);
      if (!page) throw new Error("Missing Page window");
      page.win.move(120, 40, 720, 1000);
      await settle();
      // Nothing was refused: the editor laid the whole document out.
      expect(j.editor().port.refusal).toBeNull();
      expect(read("read-html")).toBe(PAGE_BLOCKS_FIXTURE);
      await capture(shots, "page-blocks-light");
      if (process.env.YORE_PAGE_BLOCKS_PROBE) {
        const flat = read("read-offset-text");
        const { tree, id } = j.editor();
        const box = required(tree.rect(id), "scripts/native/page-blocks-gpu.test.ts:47");
        const out: Record<string, [number, number]> = {};
        for (const probe of PAGE_BLOCKS_PROBES) {
          const at = await j.pointAt(flat.indexOf(probe) + 1);
          out[probe] = [+(at.x - 1 - box.left).toFixed(2), +(at.y - box.top).toFixed(2)];
        }
        console.log(JSON.stringify(out));
      }

      // The same document in the dark scheme.
      const window = j.desktop.renderer.window;
      const poll = window.poll.bind(window);
      window.poll = () => ({ ...poll(), dark: true });
      await settle();
      expect(j.editor().port.refusal).toBeNull();
      await capture(shots, "page-blocks-dark");
      window.poll = poll;
      await settle();

      // A click on a link is the link's: Page dispatches it to the app that
      // owns its scheme (Surf, for https), and the caret goes there as in the
      // browser. Surf's engine is not drawn natively, so its instance only
      // records the URL here.
      const clicked: string[] = [];
      const { loadAppModule } = await import("../../sdk/system/apps.ts");
      const surf = await loadAppModule("surf");
      surf.openUrl = (url) => {
        clicked.push(String(url));
      };
      const flat = read("read-offset-text");
      const link = await pointAt(flat.indexOf("link") + 2);
      await Bun.sleep(600); // past the double-click interval
      mouse(0x400, link.x, link.y);
      mouse(0x401, link.x, link.y);
      mouse(0x402, link.x, link.y);
      await settle();
      expect(clicked).toEqual(["https://example.com/"]);

      // Enter at the end of a list item starts the next item, and typing
      // fills it: the new item draws its own marker.
      const deep = await pointAt(flat.indexOf("Deep") + 4);
      await Bun.sleep(600);
      mouse(0x400, deep.x, deep.y);
      mouse(0x401, deep.x, deep.y);
      mouse(0x402, deep.x, deep.y);
      await settle();
      key("Enter");
      text(TEXT_INPUT, "Deeper");
      await settle();
      // The shared owner keeps the new item's placeholder break, as in the browser.
      expect(read("read-html")).toContain("<ul><li>Deep</li><li>Deeper<br></li></ul>");

      // The toolbar's Quote style turns the paragraph after the list into a
      // quote; Paragraph turns it back.
      const after = await pointAt(read("read-offset-text").indexOf("After") + 1);
      await Bun.sleep(600);
      mouse(0x400, after.x, after.y);
      mouse(0x401, after.x, after.y);
      mouse(0x402, after.x, after.y);
      await settle();
      required(page.driver, "scripts/native/page-blocks-gpu.test.ts:107").formatBlock("BLOCKQUOTE");
      await settle();
      expect(read("read-html")).toContain("<blockquote>After</blockquote>");
      expect(j.editor().port.refusal).toBeNull();
      await capture(shots, "page-blocks-edited");
      required(page.driver, "scripts/native/page-blocks-gpu.test.ts:112").formatBlock("P");
      await settle();
      expect(read("read-html")).toEndWith("<p>After</p>");
    } finally {
      await j.dispose();
    }
  },
  120_000,
);

gpu(
  "Page draws merged table cells (colspan, rowspan) where browser Page does",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-blocks-gpu.test.ts:125"),
      "page-spans-gpu",
    );
    const { settle, capture, read } = j;
    try {
      await j.openPage("/Home/Documents/Spans.page", PAGE_SPANS_FIXTURE);
      const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
      const { getWindowInstance } =
        await import("../../sdk/system/windows/internal/window-instance.ts");
      const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
      const page = getAllInstanceWindows("page")
        .map((win) => getWindowInstance(win, pageWindowInstanceKey))
        .find(Boolean);
      if (!page) throw new Error("Missing Page window");
      page.win.move(120, 40, 720, 1000);
      await settle();
      expect(j.editor().port.refusal).toBeNull();
      await capture(shots, "page-spans");
      const flat = read("read-offset-text");
      const { tree, id } = j.editor();
      const box = required(tree.rect(id), "scripts/native/page-blocks-gpu.test.ts:143");
      const out: Record<string, [number, number]> = {};
      for (const probe of PAGE_SPANS_PROBES) {
        const at = await j.pointAt(flat.indexOf(probe) + 1);
        out[probe] = [+(at.x - 1 - box.left).toFixed(2), +(at.y - box.top).toFixed(2)];
      }
      if (process.env.YORE_PAGE_BLOCKS_PROBE) console.log(JSON.stringify(out));
      // Within the text layout tolerance of the browser's places.
      for (const probe of PAGE_SPANS_PROBES) {
        expect(Math.abs(out[probe][0] - PAGE_SPANS_BROWSER[probe][0])).toBeLessThan(2.5);
        expect(Math.abs(out[probe][1] - PAGE_SPANS_BROWSER[probe][1])).toBeLessThan(2.5);
      }
    } finally {
      await j.dispose();
    }
  },
  120_000,
);

gpu(
  "Page draws tables on the Skia renderer, and Tab moves between cells and indents list items",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-blocks-gpu.test.ts:165"),
      "page-tables-gpu",
    );
    const { read, settle, capture, mouse, key, pointAt, command } = j;
    try {
      await j.openPage(
        "/Home/Documents/Tables.page",
        PAGE_TABLES_FIXTURE + "<ul><li>Item</li><li>Next item</li></ul>",
      );
      const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
      const { getWindowInstance } =
        await import("../../sdk/system/windows/internal/window-instance.ts");
      const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
      const page = getAllInstanceWindows("page")
        .map((win) => getWindowInstance(win, pageWindowInstanceKey))
        .find(Boolean);
      if (!page) throw new Error("Missing Page window");
      page.win.move(120, 40, 720, 1000);
      await settle();
      expect(j.editor().port.refusal).toBeNull();
      await capture(shots, "page-tables");

      // A click in a cell, then Tab: the next cell's content is selected;
      // Shift+Tab goes back.
      const flat = read("read-offset-text");
      const head = await pointAt(flat.indexOf("Head") + 2);
      command({ type: "set-selection", selection: { from: 0, to: 0 } });
      await settle();
      mouse(0x400, head.x, head.y);
      mouse(0x401, head.x, head.y);
      mouse(0x402, head.x, head.y);
      await settle();
      key("Tab");
      await settle();
      expect(read("read-selected-text")).toBe("Two");
      key("Tab");
      await settle();
      expect(read("read-selected-text")).toBe("a");
      key("Tab", SHIFT);
      await settle();
      expect(read("read-selected-text")).toBe("Two");

      // In a list item Tab indents it under the one before, Shift+Tab
      // outdents it again.
      const item = await pointAt(flat.indexOf("Next item") + 1);
      await Bun.sleep(600);
      mouse(0x400, item.x, item.y);
      mouse(0x401, item.x, item.y);
      mouse(0x402, item.x, item.y);
      await settle();
      key("Tab");
      await settle();
      expect(read("read-html")).toEndWith("<ul><li>Item<ul><li>Next item</li></ul></li></ul>");
      await capture(shots, "page-tables-indented");
      key("Tab", SHIFT);
      await settle();
      expect(read("read-html")).toEndWith("<ul><li>Item</li><li>Next item</li></ul>");
    } finally {
      await j.dispose();
    }
  },
  120_000,
);

gpu(
  "Page draws, selects, inserts and deletes FancyText and Clipart on the Skia renderer",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-blocks-gpu.test.ts:230"),
      "page-objects-gpu",
    );
    const { read, settle, capture, mouse, key, command } = j;
    try {
      await j.openPage("/Home/Documents/Objects.page", PAGE_OBJECTS_FIXTURE);
      const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
      const { getWindowInstance } =
        await import("../../sdk/system/windows/internal/window-instance.ts");
      const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
      const page = getAllInstanceWindows("page")
        .map((win) => getWindowInstance(win, pageWindowInstanceKey))
        .find(Boolean);
      if (!page) throw new Error("Missing Page window");
      page.win.move(120, 40, 720, 600);
      await settle();
      expect(j.editor().port.refusal).toBeNull();
      await capture(shots, "page-objects");
      const { tree, id } = j.editor();
      const box = required(tree.rect(id), "scripts/native/page-blocks-gpu.test.ts:247");

      // The caret is the text's own height, as Chromium draws it, not the
      // line box: on the line with the 90px FancyText Chromium's is 15px at
      // 67.13 (docs/repros/page-blocks.mjs), and on the next line 15px at 139.
      for (const [offset, top] of [
        [2, 67.13],
        [5, 67.13],
        [21, 139],
      ] as const) {
        command({ type: "set-selection", selection: { from: offset, to: offset } });
        await settle();
        const caret = j.desktop.renderer.host.renderer.editingTarget()?.caret;
        if (!caret) throw new Error("The editor reported no caret");
        expect(Math.abs(caret.top - box.top - top)).toBeLessThan(0.6);
        expect(Math.abs(caret.height - 15)).toBeLessThan(0.6);
      }

      const clicks: unknown[] = [];
      required(page.surface, "scripts/native/page-blocks-gpu.test.ts:266").onEmbedClick((embed) =>
        clicks.push(embed),
      );
      // A click on the FancyText selects it (Page's float bar appears), and
      // its box is where Chromium puts it: 52.28, 31, 160 × 90 in the editor.
      mouse(0x400, box.left + 52 + 80, box.top + 31 + 45);
      mouse(0x401, box.left + 52 + 80, box.top + 31 + 45);
      mouse(0x402, box.left + 52 + 80, box.top + 31 + 45);
      await settle();
      const selected = command({ type: "read-selected-embed" });
      if (selected?.type !== "embed" || !selected.value)
        throw new Error(`No object selected; clicks ${JSON.stringify(clicks)}`);
      expect(selected.value.kind).toBe("fancytext");
      const rect = selected.value.rect;
      expect(Math.abs(rect.left - box.left - 52.28)).toBeLessThan(0.5);
      expect(Math.abs(rect.top - box.top - 31)).toBeLessThan(0.5);
      expect(rect.width).toBeCloseTo(160, 3);
      expect(rect.height).toBeCloseTo(90, 3);
      await capture(shots, "page-objects-selected");

      // A resize that moves the scroll without a new presentation keeps the
      // float bar on the object: scroll a short window down, then grow it
      // back so the scroll clamps to the top.
      const barRect = () => {
        let found: { top: number } | null = null;
        for (const t of j.trees())
          t.scene.walk((node) => {
            const label = (node.state as { semantics?: { label?: string } }).semantics?.label;
            if (label === "Image layout") found = t.rect(node.id);
          });
        return found as { top: number } | null;
      };
      page.win.move(120, 40, 720, 260);
      await settle();
      for (let step = 0; step < 6; step++) j.wheel(box.left + 200, box.top + 60, -3);
      await settle();
      const scrolled = command({ type: "read-selected-embed" });
      if (scrolled?.type !== "embed" || !scrolled.value)
        throw new Error("Selection lost on scroll");
      expect(scrolled.value.rect.top).toBeLessThan(box.top + 31);
      page.win.move(120, 40, 720, 600);
      await settle();
      const restored = command({ type: "read-selected-embed" });
      if (restored?.type !== "embed" || !restored.value)
        throw new Error("Selection lost on resize");
      expect(restored.value.rect.top).toBeCloseTo(box.top + 31, 3);
      // Under the object: its bottom (31 + 90) and Page's 4px gap.
      await j.until("the float bar to follow", () => barRect()?.top === box.top + 125);
      // Page's float bar (an absolute box in the editor's positioned
      // host) floats the selection: its right button is Float right.
      let bar: { left: number; top: number; width: number; height: number } | null = null;
      for (const t of j.trees())
        t.scene.walk((node) => {
          const label = (node.state as { semantics?: { label?: string } }).semantics?.label;
          if (label === "Image layout") bar = t.rect(node.id);
        });
      const readBar = (): typeof bar => bar;
      const floatBar = readBar();
      if (!floatBar) throw new Error("Page's float bar did not appear");
      const { left, top, width, height } = floatBar;
      // Below the object, inside the editor.
      expect(top).toBeGreaterThan(rect.top + rect.height);
      expect(top).toBeLessThan(box.top + box.height);
      for (const type of [0x400, 0x401, 0x402] as const)
        mouse(type, left + width - 14, top + height / 2);
      await settle();
      await j.until("the float", () => read("read-html").includes("float:right"));
      expect(j.editor().port.refusal).toBeNull();
      const floated = command({ type: "read-selected-embed" });
      if (floated?.type !== "embed" || !floated.value) throw new Error("Selection lost on float");
      // Floated right (margin 0 0 8px 12px): its right edge meets the content
      // box's (20px padding) and its top the first line's.
      expect(floated.value.rect.left + floated.value.rect.width).toBeCloseTo(box.right - 20, 3);
      expect(floated.value.rect.top).toBeCloseTo(box.top + 16, 3);
      await capture(shots, "page-objects-floated");

      // White space collapses across the float's anchor ("Text after", one
      // space), so the Clipart sits where Chromium puts it: 83.95, 16.
      const click = async (x: number, y: number) => {
        for (const type of [0x400, 0x401, 0x402] as const) mouse(type, x, y);
        await settle();
        const value = command({ type: "read-selected-embed" });
        if (value?.type !== "embed" || !value.value) throw new Error("No object selected");
        return value.value;
      };
      const cat = await click(box.left + 84 + 60, box.top + 16 + 60);
      expect(cat.kind).toBe("clipart");
      expect(Math.abs(cat.rect.left - box.left - 83.95)).toBeLessThan(0.5);
      expect(cat.rect.top - box.top).toBeCloseTo(16, 3);
      expect((await click(box.left + 540 + 80, box.top + 16 + 45)).kind).toBe("fancytext");

      // Backspace deletes the selected object.
      key("Backspace");
      await settle();
      await j.until("the deletion", () => !read("read-html").includes("fancytext"));
      expect(read("read-html")).toStartWith("<p>Text  after <img");

      // FancyText made without a browser inserts and draws.
      const { renderFancyTextMarkup } = await import("../../sdk/lib/fancytext.ts");
      await required(page.surface, "scripts/native/page-blocks-gpu.test.ts:360").insertInline(
        required(renderFancyTextMarkup("Yore", 25), "scripts/native/page-blocks-gpu.test.ts:360"),
        { from: 0, to: 0 },
      );
      await settle();
      expect(read("read-html")).toContain('class="fancytext" data-style="25" data-text="Yore"');
      expect(j.editor().port.refusal).toBeNull();
      await capture(shots, "page-objects-inserted");

      // Insert Clipart: the picker shows its bundle (SVG thumbnails)
      // natively, a double-click on a tile picks it, and the art inserts.
      required(page.driver, "scripts/native/page-blocks-gpu.test.ts:368").insertClipart();
      let tile: { left: number; top: number; width: number; height: number } | null = null;
      await j.until("the Clipart picker", () => {
        for (const t of j.trees())
          t.scene.walk((node) => {
            const tooltip = (node.state as { content?: { tooltip?: string } }).content?.tooltip;
            if (tooltip === "Heart") tile = t.rect(node.id);
          });
        return tile !== null;
      });
      await Bun.sleep(500);
      await capture(shots, "page-objects-clipart-picker");
      const readTile = (): typeof tile => tile;
      const at = required(readTile(), "Page clipart tile did not appear");
      const [x, y] = [at.left + at.width / 2, at.top + at.height / 2];
      for (const type of [0x400, 0x401, 0x402, 0x401, 0x402] as const) mouse(type, x, y);
      await j.until("the picked Clipart", () =>
        read("read-html").includes('data-clipart-id="heart"'),
      );
      await settle();
      expect(j.editor().port.refusal).toBeNull();
      await capture(shots, "page-objects-clipart-inserted");
    } finally {
      await j.dispose();
    }
  },
  120_000,
);

gpu(
  "Page's exports on the Skia renderer are what browser Page writes",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-blocks-gpu.test.ts:399"),
      "page-exports-gpu",
    );
    try {
      // The light scheme, as the browser reference was taken (the host's
      // appearance may be dark).
      const window = j.desktop.renderer.window;
      const poll = window.poll.bind(window);
      window.poll = () => ({ ...poll(), dark: false });
      await j.openPage("/Home/Documents/Export.page", PAGE_EXPORT_FIXTURE);
      const { getAllInstanceWindows } = await import("../../sdk/system/windows/mount.ts");
      const { getWindowInstance } =
        await import("../../sdk/system/windows/internal/window-instance.ts");
      const { pageWindowInstanceKey } = await import("../../apps/page/driver.ts");
      const page = getAllInstanceWindows("page")
        .map((win) => getWindowInstance(win, pageWindowInstanceKey))
        .find(Boolean);
      if (!page?.surface) throw new Error("Missing Page window");
      await j.settle();
      expect(j.editor().port.refusal).toBeNull();
      // docs/repros/page-exports.browser.json: Chromium 153, browser Page in
      // the light scheme (docs/repros/page-blocks.mjs `runExports`).
      const browser = (await import("../../docs/repros/page-exports.browser.json")).default;
      const { richTextToMarkdown } = await import("../../sdk/gui/rich-text-export.ts");
      const { toRichTextBlocks } = await import("../../sdk/gui/internal/document-blocks.ts");
      expect(richTextToMarkdown(await page.surface.checkpointTree())).toBe(browser.markdown);
      expect(
        JSON.parse(JSON.stringify(toRichTextBlocks(page.surface.getDocument().blocks))),
      ).toEqual(browser.blocks);
      expect(await page.surface.checkpointStandaloneHtml()).toBe(browser.standalone);
      // The status bar counts the rendered text as browser Page now does:
      // 22 words, 97 chars (an image adds nothing, FancyText its words).
      const status: string[] = [];
      for (const tree of j.trees())
        tree.scene.walk((node) => {
          const text = (node.state.content as { text?: unknown }).text;
          if (typeof text === "string" && /^\d+ (words?|chars?)$/.test(text)) status.push(text);
        });
      expect(status).toEqual(["22 words", "97 chars"]);

      // PDF: the document as the editor lays it out, at 2x, cut into letter
      // pages the way the browser export cuts its picture.
      const pdf = await page.surface.exportPdf();
      const text = new TextDecoder("latin1").decode(pdf);
      expect(text.startsWith("%PDF-1.4")).toBe(true);
      const images = [...text.matchAll(/\/Width (\d+) \/Height (\d+)/g)].map(([, w, h]) => [
        Number(w),
        Number(h),
      ]);
      const { tree, id } = j.editor();
      expect(images[0][0]).toBe(
        Math.ceil(required(tree.rect(id), "scripts/native/page-blocks-gpu.test.ts:447").width * 2),
      );
      expect(
        required(text.match(/\/Type \/Page\b/g), "scripts/native/page-blocks-gpu.test.ts:448")
          .length,
      ).toBe(images.length);
      // Each page's JPEG decodes, and the first has ink on it.
      const { createNativeSkia } = await import("../../sdk/platform/native/skia/ffi.ts");
      const native = createNativeSkia(
        required(library, "scripts/native/page-blocks-gpu.test.ts:451"),
      );
      const kit = native.kit;
      let at = 0;
      for (let page = 0; page < images.length; page++) {
        const start = pdf.indexOf(
          0xff,
          text.indexOf("stream\n", text.indexOf("/DCTDecode", at)) + 7,
        );
        const end = text.indexOf("\nendstream", start);
        at = end;
        const image = kit.MakeImageFromEncoded(pdf.slice(start, end));
        expect(image).not.toBeNull();
        const dimensions = required(images[page], "expected page dimensions");
        const width = required(dimensions[0], "expected page width"),
          height = required(dimensions[1], "expected page height");
        expect([
          required(image, "scripts/native/page-blocks-gpu.test.ts:464").width(),
          required(image, "scripts/native/page-blocks-gpu.test.ts:464").height(),
        ]).toEqual([width, height]);
        if (page === 0) {
          // Not a blank page: draw it and count dark pixels (the text).
          const raster = required(
            kit.MakeSurface(width, height),
            "scripts/native/page-blocks-gpu.test.ts:467",
          );
          const canvas = raster.getCanvas();
          canvas.drawImage(
            required(image, "scripts/native/page-blocks-gpu.test.ts:469"),
            0,
            0,
            null,
          );
          const pixels = required(
            canvas.readPixels(0, 0, {
              width,
              height,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "scripts/native/page-blocks-gpu.test.ts:470",
          );
          let ink = 0;
          for (let i = 0; i < pixels.length; i += 4)
            if (
              required(pixels[i], "expected red") +
                required(pixels[i + 1], "expected green") +
                required(pixels[i + 2], "expected blue") <
              384
            )
              ink++;
          expect(ink).toBeGreaterThan(2000);
          raster.dispose();
        }
        required(image, "scripts/native/page-blocks-gpu.test.ts:483").delete();
      }
      native.dispose();
      if (shots) await Bun.write(`${shots}/page-export.pdf`, pdf);
    } finally {
      await j.dispose();
    }
  },
  120_000,
);
