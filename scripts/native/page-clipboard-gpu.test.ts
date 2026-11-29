import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { GUI, SHIFT, TEXT_INPUT, startPageJourney } from "./page-journey.ts";

// Page on the Skia renderer, in the real SDL/Metal desktop: Cmd+C puts the
// selection on the macOS pasteboard as text and HTML, Cmd+V pastes HTML from
// it (sanitized) and Cmd+Shift+V its text, a right click opens Page's own
// menu whose Copy works, and Cmd+F's find marks the matches.
const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpu = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
const shots = process.env.YORE_NATIVE_PAGE_SCREENSHOTS;

gpu(
  "Page's clipboard, context menu and find work on the Skia renderer",
  async () => {
    const j = await startPageJourney(
      required(library, "scripts/native/page-clipboard-gpu.test.ts:15"),
      "page-clipboard-gpu",
    );
    const { key, text, mouse, command, read, settle, capture, pointAt, until, find } = j;
    const window = () => j.desktop.renderer.window;
    try {
      await j.openPage(
        "/Home/Documents/Clipboard.page",
        "<p>Copy <b>this bold</b> word.</p><p>Find the fox, the other fox.</p>",
      );
      // Cmd+C: the macOS pasteboard holds the rendered text and the markup.
      command({ type: "set-selection", selection: { from: 5, to: 14 } });
      await settle();
      key("c", GUI);
      await until("the copy", () => window().readClipboardText() === "this bold");
      expect(window().readClipboardHtml()).toBe("<b>this bold</b>");

      // Cmd+V pastes HTML from another application, sanitized.
      expect(window().writeClipboardRich("pasted", "<i>pasted</i><script>x()</script>")).toBe(true);
      command({ type: "set-selection", selection: { from: 0, to: 0 } });
      await settle();
      key("v", GUI);
      await settle();
      expect(read("read-html")).toStartWith("<p><i>pasted</i>Copy");
      // Cmd+Shift+V pastes its text (here inside the italic run the caret is in).
      key("v", GUI | SHIFT);
      await settle();
      expect(read("read-html")).toStartWith("<p><i>pastedpasted</i>Copy");

      // A right click inside a selection opens Page's menu over it.
      const at = read("read-offset-text").indexOf("this");
      const word = await pointAt(at + 2);
      command({ type: "set-selection", selection: { from: at, to: at + 4 } });
      await settle();
      mouse(0x400, word.x, word.y);
      mouse(0x401, word.x, word.y, 3);
      mouse(0x402, word.x, word.y, 3);
      await until("Page's menu", () => !!find((content) => content.text === "Copy"));
      await capture(shots, "page-context-menu");
      const copy = required(
        find((content) => content.text === "Copy"),
        "scripts/native/page-clipboard-gpu.test.ts:52",
      ).rect;
      mouse(0x400, copy.left + copy.width / 2, copy.top + copy.height / 2);
      mouse(0x401, copy.left + copy.width / 2, copy.top + copy.height / 2);
      mouse(0x402, copy.left + copy.width / 2, copy.top + copy.height / 2);
      await until("the menu's copy", () => window().readClipboardText() === "this");

      // Cmd+F, then type: every match is marked and the first selected.
      key("f", GUI);
      await Bun.sleep(300);
      text(TEXT_INPUT, "fox");
      await until("the find", () => {
        const selected = command({ type: "read-selected-text" });
        return selected?.type === "string" && selected.value === "fox";
      });
      await capture(shots, "page-find");
      // The Find field holds one line: the wheel over it scrolls nothing.
      const target = () => j.desktop.renderer.host.renderer.editingTarget();
      const before = required(
        required(target(), "scripts/native/page-clipboard-gpu.test.ts:69").caret,
        "scripts/native/page-clipboard-gpu.test.ts:69",
      );
      expect(required(target(), "scripts/native/page-clipboard-gpu.test.ts:70").multiline).toBe(
        false,
      );
      for (const dy of [-3, -3]) {
        j.wheel(before.left, before.top + before.height / 2, dy);
        await settle();
      }
      expect(required(target(), "scripts/native/page-clipboard-gpu.test.ts:75").caret).toEqual(
        before,
      );
      const flat = read("read-offset-text");
      expect(command({ type: "read-selection" })).toEqual({
        type: "selection",
        value: { from: flat.indexOf("fox"), to: flat.indexOf("fox") + 3, direction: "forward" },
      });
      // The Find field's × (the toolkit SearchField's own, drawn by every
      // renderer) clears the search and its count.
      expect(find((content) => content.text === "1/2")).not.toBeNull();
      let clear: ReturnType<ReturnType<typeof j.trees>[number]["rect"]> | null = null;
      for (const tree of j.trees())
        tree.scene.walk((node) => {
          const semantics = (node.state as { semantics?: { label?: string } }).semantics;
          if (!clear && semantics?.label === "Clear") clear = tree.rect(node.id);
        });
      const readClear = (): typeof clear => clear;
      const button = readClear();
      if (!button) throw new Error("The Find field has no clear button");
      const { left, top, width, height } = button;
      for (const type of [0x400, 0x401, 0x402] as const)
        mouse(type, left + width / 2, top + height / 2);
      await until("the cleared search", () => !!find((content) => content.text === "0/0"));
    } finally {
      await j.dispose();
    }
  },
  120_000,
);
