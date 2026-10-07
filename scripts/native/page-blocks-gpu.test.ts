import { expect, test } from "bun:test";
import { SHIFT, TEXT_INPUT, startPageJourney } from "./page-journey.ts";
import {
  PAGE_BLOCKS_FIXTURE,
  PAGE_BLOCKS_PROBES,
  PAGE_TABLES_FIXTURE,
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
    const j = await startPageJourney(library!, "page-blocks-gpu");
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
        const box = tree.rect(id)!;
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

      // A click on a link is the link's: the application hears it (Page opens
      // internal links), and the caret goes there as in the browser.
      const clicked: string[] = [];
      page.surface!.onLinkClick((href) => {
        clicked.push(href);
        return false;
      });
      const flat = read("read-offset-text");
      const link = await pointAt(flat.indexOf("link") + 2);
      await Bun.sleep(600); // past the double-click interval
      mouse(0x400, link.x, link.y);
      mouse(0x401, link.x, link.y);
      mouse(0x402, link.x, link.y);
      await settle();
      expect(clicked).toEqual(["https://example.com"]);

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
      page.driver!.formatBlock("BLOCKQUOTE");
      await settle();
      expect(read("read-html")).toContain("<blockquote>After</blockquote>");
      expect(j.editor().port.refusal).toBeNull();
      await capture(shots, "page-blocks-edited");
      page.driver!.formatBlock("P");
      await settle();
      expect(read("read-html")).toEndWith("<p>After</p>");
    } finally {
      await j.dispose();
    }
  },
  120_000,
);

gpu(
  "Page draws tables on the Skia renderer, and Tab moves between cells and indents list items",
  async () => {
    const j = await startPageJourney(library!, "page-tables-gpu");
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
