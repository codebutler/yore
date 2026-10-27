// Control characters inside a line of code on the Skia renderer. The editing
// session's lines end only at "\n" (a lone "\r" is projected to one), and the
// DOM's `white-space: pre` draws vertical tab, form feed and the Unicode line
// and paragraph separators inside the line. SkParagraph instead breaks the
// line at each of those four (measured on CanvasKit: no other C0, C1 or
// format character does), so a block shaped taller than its newline count
// and the fixed-strut editor took the desktop down ("Shaped editor block
// violates the measured fixed-strut height") — any text file with a form
// feed, or a binary opened in Text.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { CodeEditor } from "../../gui/internal/widgets/code-editor.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

const WIDTH = 480;
const HEIGHT = 240;

function mount(document: string, wrap: boolean) {
  const surface = kit.MakeSurface(WIDTH, HEIGHT)!;
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont, code: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const editor = new CodeEditor().doc(document).grow().lineWrap(wrap);
  const root = new Window({
    frame: { name: "controls", noTitlebar: true, width: WIDTH, height: HEIGHT },
  });
  root.flexCol().items("stretch").child(editor);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: WIDTH,
        viewportHeight: HEIGHT,
        containingWidth: WIDTH,
        containingHeight: HEIGHT,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  root.reveal(false);
  root.setActive(true);
  const tree = renderer.tree(root.frameId());
  return {
    draw: () => renderer.draw(tree),
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

// Unwrapped, where every block's height is its newline count times one strut
// and the layout asserts it. (Wrapped mode measures each block, so it never
// threw; there the four characters only cost extra visual rows.)
test("line-breaking control characters stay inside their line", () => {
  const host = mount("vt[\v] ff[\f] ls[\u2028] ps[\u2029] fs[\x1c] nul[\0]\nsecond line\n", false);
  try {
    expect(() => host.draw()).not.toThrow();
  } finally {
    host.dispose();
  }
});
