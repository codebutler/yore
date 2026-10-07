import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import { SkiaText } from "../platform/renderer/skia-text.ts";
import { loadCoreFontAssets } from "../platform/font-assets.ts";
import { formatShortcut } from "./shortcuts.ts";

const kit = await init({
  locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});

// A Skia host has no OS font to fall back on (the browser's canvas mode), so
// every glyph a Mac shortcut hint can show must be in the bundled ui stack —
// a missing one throws inside the frame that draws the menu.
test("the core ui stack draws every Mac shortcut hint", async () => {
  const fonts = await loadCoreFontAssets(
    async (path) => new Uint8Array(readFileSync(new URL(`../../${path}`, import.meta.url))).buffer,
  );
  const text = new SkiaText(kit, fonts);
  try {
    const keys = ["arrowup", "arrowdown", "arrowleft", "arrowright", "escape", "enter"];
    const hints = [
      ...keys.map((key) => formatShortcut(`ctrl+alt+shift+mod+${key}`, "mac")),
      formatShortcut("mod+backspace", "mac"),
      formatShortcut("mod+delete", "mac"),
      formatShortcut("mod+s", "mac"),
    ];
    for (const hint of hints)
      expect(() => text.measure(hint, { family: "ui", size: 13 }), hint).not.toThrow();
    // Known gap: no bundled face has U+21E5 (the Tab hint, "⇥").
    expect(() => text.measure(formatShortcut("tab", "mac"), { family: "ui", size: 13 })).toThrow(
      "Missing glyph in paragraph font ui: U+21E5",
    );
  } finally {
    text.dispose();
  }
});
