import { required as requireFixture } from "../../std/testing/required.ts";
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
import { Box } from "../../gui/internal/widgets/box.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import type { EditorChrome } from "./editor-chrome-contract.ts";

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
  const surface = requireFixture(
    kit.MakeSurface(WIDTH, HEIGHT),
    "skia-editor-controls.test.ts:36: expected kit.MakeSurface(WIDTH, HEIGHT)",
  );
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont, code: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const editor = new CodeEditor().doc(document).grow().lineWrap(wrap);
  const root = new Window({
    frame: { name: "controls", noTitlebar: true, width: WIDTH, height: HEIGHT },
  });
  const sibling = new Box().w(20).h(10).shrink(0);
  root.flexCol().items("stretch").children([editor, sibling]);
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
    root,
    editor,
    sibling,
    tree,
    renderer,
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

test("editor chrome anchors follow placement while its window raster is reused", async () => {
  const host = mount("hello\nworld", false);
  const chrome: EditorChrome[] = [];
  let disposed = false;
  let redirect = false;
  widgetKernel(host.editor).onEvent("code-editor-chrome", (event) => {
    if (event.type !== "code-editor-chrome") return;
    chrome.push(event.chrome);
    host.editor.rect(); // Publishing chrome must allow reentrant geometry reads.
    if (redirect) {
      redirect = false;
      host.root.setGeometry({ left: 40, top: 50 });
    }
  });
  try {
    host.draw();
    await Bun.sleep(0);
    host.draw();
    const before = requireFixture(
      chrome.at(-1),
      "skia-editor-controls.test.ts:112: expected chrome.at(-1)",
    );
    expect(before).toBeDefined();
    const beforeSibling = chrome.length;
    host.sibling.w(30);
    host.draw();
    await Bun.sleep(0);
    expect(chrome).toHaveLength(beforeSibling);
    host.draw(); // Adopt the sibling damage snapshot before testing reuse.
    await Bun.sleep(0);
    const picture = host.tree.cachedPicture;
    host.root.setGeometry({ left: 20, top: 30 });
    host.tree.flush();
    host.draw();
    await Bun.sleep(0);
    const after = requireFixture(
      chrome.at(-1),
      "skia-editor-controls.test.ts:126: expected chrome.at(-1)",
    );
    expect(after.space.left).toBe(before.space.left + 20);
    expect(after.space.top).toBe(before.space.top + 30);
    expect(after.caret.left).toBe(before.caret.left + 20);
    expect(after.caret.top).toBe(before.caret.top + 30);
    expect(host.tree.cachedPicture).toBe(picture);
    const count = chrome.length;
    redirect = true;
    host.root.setGeometry({ left: 30, top: 40 });
    host.tree.flush();
    await Bun.sleep(0);
    expect(chrome).toHaveLength(count + 2);
    expect(
      requireFixture(chrome.at(-1), "skia-editor-controls.test.ts:138: expected chrome.at(-1)")
        .space.left,
    ).toBe(before.space.left + 40);
    host.root.setGeometry({ left: 0, top: 0 });
    host.tree.flush();
    await Bun.sleep(0);
    expect(
      requireFixture(chrome.at(-1), "skia-editor-controls.test.ts:142: expected chrome.at(-1)")
        .space,
    ).toEqual(before.space);
    const returned = chrome.length;
    host.draw();
    await Bun.sleep(0);
    expect(chrome).toHaveLength(returned);
    host.root.setGeometry({ left: 10 });
    host.tree.flush();
    host.dispose();
    disposed = true;
    await Bun.sleep(0);
    expect(chrome).toHaveLength(returned);
  } finally {
    if (!disposed) host.dispose();
  }
});

test("placement notifications skip hidden editors and incomplete ancestor layouts", async () => {
  const host = mount("hello", false);
  const chrome: EditorChrome[] = [];
  widgetKernel(host.editor).onEvent("code-editor-chrome", (event) => {
    if (event.type === "code-editor-chrome") chrome.push(event.chrome);
  });
  const has = host.tree.layout.has.bind(host.tree.layout);
  try {
    host.draw();
    await Bun.sleep(0);
    const count = chrome.length;
    host.root.setGeometry({ left: 20 });
    host.tree.flush();
    // A threaded replica may temporarily lack an ancestor after reparenting.
    const parent = host.tree.scene.get(host.editor.id).parent;
    host.tree.layout.has = (id) => id !== parent && has(id);
    await Bun.sleep(0);
    expect(chrome).toHaveLength(count);
    host.tree.layout.has = has;
    host.editor.hidden();
    host.tree.flush();
    host.root.setGeometry({ left: 40 });
    host.tree.flush();
    await Bun.sleep(0);
    expect(chrome).toHaveLength(count);
  } finally {
    host.tree.layout.has = has;
    host.dispose();
  }
});

test("a right press moves the caret to the pressed place, and leaves a selection it is inside", () => {
  const host = mount("one two\nthree four", false);
  const at = (line: number, col: number) => {
    host.editor.setSelection({ line, col });
    host.draw();
    return requireFixture(host.editor.caretBounds(), "expected caret bounds");
  };
  const press = (box: { left: number; top: number; bottom: number }) =>
    host.renderer.pointer(host.tree, {
      type: "down",
      x: box.left + 1,
      y: (box.top + box.bottom) / 2,
      pointerId: 1,
      button: 2,
      buttons: 2,
      pointerType: "mouse",
    });
  try {
    const four = at(2, 7);
    at(1, 1);
    press(four);
    expect(host.editor.selectionRange()).toEqual({
      from: { line: 2, col: 7 },
      to: { line: 2, col: 7 },
    });
    host.tree.editor(host.editor.id).apply({ type: "select", anchor: 8, focus: 18 });
    const selected = host.editor.selectionRange();
    press(four);
    expect(host.editor.selectionRange()).toEqual(selected);
  } finally {
    host.dispose();
  }
});
