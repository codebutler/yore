import { required as requireFixture } from "../../std/testing/required.ts";
// The shared scroll policy (#1505) on the Skia renderer: scrolling keys, the
// pressed-node anchor, and focus revealing its control. The policy is
// sdk/gui's; this tree only reports metrics and realizes offsets.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { ScrollView } from "../../gui/internal/widgets/scroll-view.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Input } from "../../gui/internal/widgets/input.ts";
import type { Widget } from "../../gui/internal/widgets/widget.ts";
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
const shift = { shift: true, alt: false, ctrl: false, meta: false };
const ctrl = { shift: false, alt: false, ctrl: true, meta: false };

function mount(root: Widget, size = 100) {
  const surface = requireFixture(
    kit.MakeSurface(size, size),
    "skia-scroll-policy.test.ts:30: expected kit.MakeSurface(size, size)",
  );
  const text = new SkiaText(kit, { ui: uiFont, mono: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: size,
        viewportHeight: size,
        containingWidth: size,
        containingHeight: size,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.id);
  return {
    renderer,
    tree,
    top: (id: number) => tree.scrollOffsets.get(id)?.top ?? 0,
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

/** A 100×100 scroll view: a button, a text field, 500px of rows, a
 *  button, 500px more rows. */
function page() {
  const root = new ScrollView().w(100).h(100).hideScrollbar();
  const first = new Button("First").h(20).flexNone();
  const field = new Input().h(20).flexNone();
  const rows = () => Array.from({ length: 25 }, () => new Box().w(100).h(20).flexNone());
  const before = rows();
  const last = new Button("Last").h(20).flexNone();
  root.children([first, field, ...before, last, ...rows()]);
  return { root, first, field, before, last };
}

test("scrolling keys move the scroller by the browser's steps", () => {
  const { root, first } = page();
  const app = mount(root);
  try {
    // Press a row (not focusable): keys scroll from there.
    app.renderer.pointer(app.tree, { type: "down", x: 10, y: 50 });
    app.renderer.pointer(app.tree, { type: "up", x: 10, y: 50 });
    expect(app.top(root.id)).toBe(0);
    expect(app.renderer.key(app.tree, "ArrowDown")).toBe(true);
    expect(app.top(root.id)).toBe(40);
    app.renderer.key(app.tree, "ArrowUp");
    expect(app.top(root.id)).toBe(0);
    app.renderer.key(app.tree, "PageDown");
    expect(app.top(root.id)).toBe(87.5);
    app.renderer.key(app.tree, " ");
    expect(app.top(root.id)).toBe(175);
    app.renderer.key(app.tree, " ", shift);
    expect(app.top(root.id)).toBe(87.5);
    app.renderer.key(app.tree, "PageUp");
    expect(app.top(root.id)).toBe(0);
    app.renderer.key(app.tree, "End");
    const end = app.top(root.id);
    expect(end).toBe(app.tree.scrollMetrics(root.id).scrollHeight - 100);
    // Already at the end: nothing moves and the key is not taken.
    expect(app.renderer.key(app.tree, "ArrowDown")).toBe(false);
    app.renderer.key(app.tree, "Home");
    expect(app.top(root.id)).toBe(0);
    // Chords are the window's.
    expect(app.renderer.key(app.tree, "ArrowDown", ctrl)).toBe(false);
    expect(app.top(root.id)).toBe(0);
    // A focused button leaves arrows alone, so they scroll; Space presses it.
    let pressed = 0;
    first.onClick(() => pressed++);
    first.flush();
    first.focus();
    app.renderer.key(app.tree, "ArrowDown");
    expect(app.top(root.id)).toBe(40);
    app.renderer.keySample(app.tree, {
      kind: "down",
      key: " ",
      code: "Space",
      repeat: false,
      composing: false,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    app.renderer.keySample(app.tree, {
      kind: "up",
      key: " ",
      code: "Space",
      repeat: false,
      composing: false,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    expect(pressed).toBe(1);
    expect(app.top(root.id)).toBe(40);
    // A handler that takes the key keeps it from scrolling.
    first.onKeyEvent(() => ({ type: "prevent-default" }));
    first.flush();
    app.renderer.key(app.tree, "PageDown");
    expect(app.top(root.id)).toBe(40);
  } finally {
    app.dispose();
  }
});

test("a text field keeps the scrolling keys", () => {
  const { root, field } = page();
  const app = mount(root);
  try {
    field.focus();
    for (const key of [" ", "PageDown", "ArrowDown", "End"]) app.renderer.key(app.tree, key);
    expect(app.top(root.id)).toBe(0);
    // Nor does a press inside one when nothing is focused: a terminal or an
    // engine owns its keys through its own focus, never the kernel's.
    field.blur();
    app.tree.inputs.observePointerPress(field.id);
    for (const key of [" ", "PageDown", "ArrowDown", "End"])
      expect(app.renderer.key(app.tree, key)).toBe(false);
    expect(app.top(root.id)).toBe(0);
  } finally {
    app.dispose();
  }
});

test("with nothing focused, keys scroll from where the pointer last pressed", () => {
  const outer = new ScrollView().w(100).h(100).hideScrollbar();
  const inner = new ScrollView().w(100).h(50).hideScrollbar().flexNone();
  inner.children(Array.from({ length: 10 }, () => new Box().w(100).h(20).flexNone()));
  const button = new Button("Go").h(20).flexNone();
  outer.children([inner, button, new Box().w(100).h(400).flexNone()]);
  const app = mount(outer);
  try {
    // No press and no focus: nothing to scroll from.
    expect(app.renderer.key(app.tree, "ArrowDown")).toBe(false);
    app.renderer.pointer(app.tree, { type: "down", x: 10, y: 10 });
    app.renderer.pointer(app.tree, { type: "up", x: 10, y: 10 });
    app.renderer.key(app.tree, "ArrowDown");
    expect(app.top(inner.id)).toBe(40);
    expect(app.top(outer.id)).toBe(0);
    // At the inner scroller's end the outer one takes over.
    app.renderer.key(app.tree, "End");
    app.renderer.key(app.tree, "ArrowDown");
    expect(app.top(inner.id)).toBe(150);
    expect(app.top(outer.id)).toBe(40);
    // Focus moving on supersedes the press.
    outer.scrollTo(0, 0);
    inner.scrollTo(0, 0);
    button.focus();
    app.renderer.key(app.tree, "ArrowDown");
    expect(app.top(inner.id)).toBe(0);
    expect(app.top(outer.id)).toBe(40);
  } finally {
    app.dispose();
  }
});

test("Tab reveals the next control at the nearest edge; focus() centres it; preventScroll does neither", () => {
  const { root, first, field, last } = page();
  const app = mount(root);
  try {
    field.focus();
    app.renderer.key(app.tree, "Tab");
    // `last` is 540px down: Tab brings its bottom to the viewport's bottom.
    expect(app.tree.rect(last.id)).toMatchObject({ bottom: 100 });
    root.scrollTo(0, 0);
    last.focus(true);
    expect(app.top(root.id)).toBe(0);
    first.focus();
    last.focus();
    const rect = app.tree.rect(last.id);
    expect((rect.top + rect.bottom) / 2).toBe(50);
    // Already in full view: focus() leaves it where it is.
    const centred = app.top(root.id);
    first.focus(true);
    last.focus();
    expect(app.top(root.id)).toBe(centred);
  } finally {
    app.dispose();
  }
});

test("a scroll view's unauthored axis scrolls too, as the renderer realizes it", () => {
  // ScrollView authors only overflowY; overflowX computes to auto beside it
  // (CSS Overflow 3), so a sideways wheel over wide content scrolls it.
  const root = new ScrollView().w(100).h(100).hideScrollbar();
  root.children([new Box().w(300).h(300).flexNone()]);
  const app = mount(root);
  try {
    expect(app.renderer.wheel(app.tree, { x: 50, y: 50, deltaX: 30, deltaY: 0 })).toBe(true);
    expect(app.tree.scrollOffsets.get(root.id)?.left).toBe(30);
  } finally {
    app.dispose();
  }
});
