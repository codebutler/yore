// Clipboard chords in a Skia text field are the editing session's (#1507,
// audit B11): the session recognizes the chord and says what to copy, the
// editor carries it out with the host clipboard, and the renderer keeps no
// chord table of its own.

import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Input } from "../../gui/internal/widgets/input.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("Ctrl+C/X/V in a Skia text field go through the shared session", async () => {
  const field = new Input().value("hello world").w(200);
  const root = new Box().flow("column").w(240).h(60).child(field);
  const surface = kit.MakeSurface(240, 60)!;
  const font = await Bun.file(
    fileURLToPath(new URL("../../../fonts/gf-22.woff2", import.meta.url)),
  ).arrayBuffer();
  const text = new SkiaText(kit, { ui: font, mono: font });
  const renderer = new SkiaWidgetRenderer();
  const written: string[] = [];
  let board = "PASTED";
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    editingHost: {
      keyboardPlatform: "other",
      readClipboard: () => board,
      writeClipboard: (value) => {
        written.push(value);
        board = value;
        return true;
      },
      textInput: () => {},
    },
    environment: {
      metrics: {
        viewportWidth: 240,
        viewportHeight: 60,
        containingWidth: 240,
        containingHeight: 60,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  try {
    const tree = renderer.tree(root.id);
    field.focus();
    mounted.flush();
    const ctrl = (key: string, shift = false) =>
      renderer.key(tree, key, { shift, alt: false, ctrl: true, meta: false });
    // Select "world" (Ctrl+Shift+Left), copy it.
    renderer.key(tree, "End", { shift: false, alt: false, ctrl: false, meta: false });
    expect(ctrl("ArrowLeft", true)).toBe(true);
    expect(ctrl("c")).toBe(true);
    expect(written).toEqual(["world"]);
    expect(field.getValue()).toBe("hello world");
    // Cut removes it once the host took it.
    expect(ctrl("x")).toBe(true);
    expect(written).toEqual(["world", "world"]);
    expect(field.getValue()).toBe("hello ");
    // Paste reads the host clipboard; one undo removes the paste.
    board = "there";
    expect(ctrl("v")).toBe(true);
    expect(field.getValue()).toBe("hello there");
    expect(ctrl("z")).toBe(true);
    expect(field.getValue()).toBe("hello ");
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
