import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { decodeRichTextDocument, richTextDocumentPolicy } from "../../sdk/gui/rich-text-codec.ts";
import { ALT, GUI, SHIFT, TEXT_EDITING, TEXT_INPUT, startPageJourney } from "./page-journey.ts";

// Editing Page on the Skia renderer with SDL-level input in the real
// SDL/Metal desktop: mouse clicks, drags and double clicks; typed text; an
// input-method composition; word, line and paragraph navigation with and
// without Shift; deletion, line breaks and undo. The browser half is
// docs/repros/page-editing-browser.ts. Physical keyboard, mouse and IME
// hardware are not exercised here (docs/native-rich-text-editing.md).
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const shots = process.env.YORE_NATIVE_PAGE_SCREENSHOTS;

gpu(
  "Page edits on the Skia renderer from SDL keyboard, text, IME and mouse input",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-editing-gpu.test.ts:18"),
      "page-editing-gpu",
    );
    const { mouse, key, text, command, read, settle, capture, pointAt } = j;
    try {
      await j.openPage(
        "/Home/Documents/Editing.page",
        "<h1>Native editing</h1><p>The quick brown fox.</p><p>Last paragraph.</p>",
      );

      // Click at the end of the last paragraph and type there.
      const offsets = command({ type: "read-offset-text" });
      const flat = offsets?.type === "string" ? offsets.value : "";
      const end = await pointAt(flat.indexOf("Last paragraph.") + "Last paragraph".length);
      command({ type: "set-selection", selection: { from: 0, to: 0 } });
      await settle();
      mouse(0x400, end.x, end.y);
      mouse(0x401, end.x, end.y);
      mouse(0x402, end.x, end.y);
      await settle();
      text(TEXT_INPUT, " typed");
      await settle();
      expect(read("read-html")).toContain("<p>Last paragraph typed.</p>");

      // An input method composes, shows its candidate, and commits once.
      text(TEXT_EDITING, "にほ", 2);
      await settle();
      expect(j.desktop.renderer.host.renderer.editingTarget()?.composing).toBe(true);
      await capture(shots, "page-editing-ime");
      text(TEXT_EDITING, "");
      text(TEXT_INPUT, "日本");
      await settle();
      expect(read("read-html")).toContain("<p>Last paragraph typed日本.</p>");
      expect(j.desktop.renderer.host.renderer.editingTarget()?.composing).toBe(false);

      // Option+Shift+Left selects word by word (Latin and CJK are separate
      // words, as in the browser); Backspace deletes the selection.
      key("ArrowLeft", ALT | SHIFT);
      await settle();
      expect(read("read-selected-text")).toBe("日本");
      key("ArrowLeft", ALT | SHIFT);
      await settle();
      expect(read("read-selected-text")).toBe("typed日本");
      key("Backspace");
      key("Enter");
      text(TEXT_INPUT, "New line");
      await settle();
      expect(read("read-html")).toContain("<p>Last paragraph </p><p>New line.</p>");
      await capture(shots, "page-editing-typed");

      // Up a line, Cmd+Left to its start and Cmd+Shift+Right selects it (on a
      // Mac keyboard, Home and End are the document's ends).
      key("ArrowUp");
      key("ArrowLeft", GUI);
      key("ArrowRight", GUI | SHIFT);
      await settle();
      expect(read("read-selected-text")).toBe("Last paragraph");

      // A double click selects a word; a drag selects across paragraphs.
      const quick = await pointAt(flat.indexOf("quick") + 2);
      mouse(0x400, quick.x, quick.y);
      for (const type of [0x401, 0x402, 0x401, 0x402] as const) mouse(type, quick.x, quick.y);
      await settle();
      expect(read("read-selected-text")).toBe("quick");
      const from = await pointAt(flat.indexOf("brown"));
      const to = await pointAt(flat.indexOf("Last") + 4);
      command({ type: "set-selection", selection: { from: 0, to: 0 } });
      await settle();
      await Bun.sleep(600); // past the double-click interval
      mouse(0x400, from.x, from.y);
      mouse(0x401, from.x, from.y);
      for (let step = 1; step <= 8; step++)
        mouse(0x400, from.x + ((to.x - from.x) * step) / 8, from.y + ((to.y - from.y) * step) / 8);
      mouse(0x402, to.x, to.y);
      await settle();
      expect(read("read-selected-text")).toBe("brown fox.Last");
      await capture(shots, "page-editing-drag");

      // Cmd+Z undoes through Page's own history, one step per press.
      // Cmd+Z undoes exactly one step (the typed text, not the line break
      // before it): Page's history handles the key and the editor does not
      // undo a second time.
      key("z", GUI);
      await settle();
      expect(read("read-html")).toContain("<p>Last paragraph </p><p>.</p>");
      // Page saved the edited document.
      const saved = async () =>
        decodeRichTextDocument(
          await (await j.files.readBlob("/Home/Documents/Editing.page")).text(),
          richTextDocumentPolicy(() => false),
        ).html;
      const deadline = performance.now() + 10_000;
      while (!(await saved()).includes("<p>.</p>") && performance.now() < deadline)
        await Bun.sleep(50);
      expect(await saved()).toContain("<p>Last paragraph </p><p>.</p>");
    } finally {
      await j.dispose();
    }
  },
  120_000,
);
