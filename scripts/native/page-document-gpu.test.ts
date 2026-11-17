import { required } from "../../sdk/std/testing/required.ts";
// Page's document window on the native Skia desktop: autosave, a named
// version and Revert, the title's Command Palette, a rename the window follows,
// and an edited draft's close prompt (cancel, then delete). The machinery is
// the shared document-window system (sdk/system/documents.ts); this proves it
// needs nothing from a browser. SDL events drive input, as in the other
// journeys (page-journey.ts).
import { expect, test } from "bun:test";
import { decodeRichTextDocument, richTextDocumentPolicy } from "../../sdk/gui/rich-text-codec.ts";
import { TEXT_INPUT, startPageJourney } from "./page-journey.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const shots = process.env.YORE_NATIVE_PAGE_SCREENSHOTS;
const policy = richTextDocumentPolicy(() => false);

gpu(
  "Page's document window — save, versions, title menu, rename, draft close — on Skia",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-document-gpu.test.ts:19"),
      "page-document-gpu",
    );
    const { files, command, read, settle, capture, mouse, text, until, find } = j;
    const click = async (rect: { left: number; top: number; width: number; height: number }) => {
      const x = rect.left + rect.width / 2,
        y = rect.top + rect.height / 2;
      for (const type of [0x400, 0x401, 0x402] as const) mouse(type, x, y);
      await settle();
    };
    const saved = async (path: string) =>
      decodeRichTextDocument(await (await files.readBlob(path)).text(), policy);
    try {
      const path = "/Home/Documents/Doc.page";
      await j.openPage(path, "<p>Original text.</p>");
      const { appWindows } = await import("../../sdk/system/apps.ts");
      const [win] = appWindows("page");

      // Typing marks the document edited and autosaves it.
      const end = read("read-offset-text").indexOf(".");
      command({ type: "set-selection", selection: { from: end, to: end } });
      await settle();
      text(TEXT_INPUT, " typed");
      await settle();
      const deadline = performance.now() + 10_000;
      while (!(await saved(path)).html.includes("typed") && performance.now() < deadline)
        await Bun.sleep(50);
      expect(await saved(path)).toMatchObject({
        source: "tree-v1",
        html: "<p>Original text typed.</p>",
      });

      // A named version, a later edit, then Revert to it: the editor and the
      // file go back.
      const version = await files.checkpoint(path, { label: "Before" });
      expect(version).not.toBeNull();
      text(TEXT_INPUT, " later");
      await settle();
      const later = performance.now() + 10_000;
      while (!(await saved(path)).html.includes("later") && performance.now() < later)
        await Bun.sleep(50);
      const { restoreDocumentVersion } = await import("../../sdk/system/documents.ts");
      await restoreDocumentVersion(
        win,
        required(version, "scripts/native/page-document-gpu.test.ts:59").vid,
        required(version, "scripts/native/page-document-gpu.test.ts:59").ts,
        "Before",
      );
      await until("the revert", () => read("read-html") === "<p>Original text typed.</p>");
      const reverted = performance.now() + 10_000;
      while ((await saved(path)).html.includes("later") && performance.now() < reverted)
        await Bun.sleep(50);
      expect((await saved(path)).html).toBe("<p>Original text typed.</p>");

      // Pressing the title opens the Command Palette natively; its Document
      // section is Undo and Redo (the Edit commands, with their chords), then
      // the document system's doc.* commands.
      const title = find((content) => content.windowTitleLabel !== undefined);
      if (!title?.rect) throw new Error("No document title");
      await click(title.rect);
      await until("the palette", () => !!find((content) => content.text === "Revert to"));
      // Rows and key hints as browser Page's palette shows them on a Mac.
      for (const row of [
        "Undo",
        "⌘Z",
        "Redo",
        "⇧⌘Z",
        "Open…",
        "Duplicate",
        "History",
        "Revert to",
        "Name This Version…",
      ])
        expect(find((content) => content.text === row)).not.toBeNull();
      await capture(shots, "page-document-menu");
      j.key("Escape");
      await settle();

      // A rename (Filer's, here the VFS's) is followed by the window.
      await files.rename(path, "/Home/Documents/Renamed.page");
      await until(
        "the title to follow",
        () => !!find((content) => content.windowTitleLabel === "Renamed.page"),
      );
      text(TEXT_INPUT, " again");
      await settle();
      const followed = performance.now() + 10_000;
      while (
        !(await saved("/Home/Documents/Renamed.page")).html.includes("again") &&
        performance.now() < followed
      )
        await Bun.sleep(50);
      expect((await saved("/Home/Documents/Renamed.page")).html).toContain("again");

      // An edited draft asks before it goes: Cancel keeps it, Delete closes it
      // and tears its editor down.
      const page = await (await import("../../sdk/system/apps.ts")).loadAppModule("page");
      if (!page.show) throw new Error("Page show handler is absent");
      await page.show();
      await until("the draft window", () => appWindows("page").length === 2);
      const draft = required(
        appWindows("page").find((window) => window !== win),
        "scripts/native/page-document-gpu.test.ts:111",
      );
      await until("the draft editor", () => j.trees().some((tree) => tree.richTexts.size > 0));
      await Bun.sleep(800);
      j.focusWindow();
      draft.activate();
      await settle();
      text(TEXT_INPUT, "Draft words");
      await settle();
      const { closeWindow } = await import("../../sdk/system/windows.ts");
      const closing = closeWindow(draft);
      await until(
        "the draft prompt",
        () => !!find((content) => content.text === "Delete this draft?"),
      );
      await capture(shots, "page-document-draft-prompt");
      const cancel = find((content) => content.text === "Cancel");
      if (!cancel?.rect) throw new Error("No Cancel button");
      await click(cancel.rect);
      expect(await closing).toBe(false);
      expect(appWindows("page")).toHaveLength(2);
      const deleting = closeWindow(draft);
      await until("the draft prompt again", () => !!find((content) => content.text === "Delete"));
      const remove = find((content) => content.text === "Delete");
      await click(
        required(
          required(remove, "scripts/native/page-document-gpu.test.ts:134").rect,
          "scripts/native/page-document-gpu.test.ts:134",
        ),
      );
      expect(await deleting).toBe(true);
      await until("the draft to close", () => appWindows("page").length === 1);
      // Its editor is torn down with it (the close effect runs first).
      const editors = () => j.trees().reduce((sum, tree) => sum + tree.richTexts.size, 0);
      await until("the draft's editor to go", () => editors() === 1);
    } finally {
      await j.dispose();
    }
  },
  180_000,
);
