import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { SkiaText } from "./skia-text.ts";
import { themePalette } from "../theme-palette.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;

// Every geometry read flushes first, and one pointer move over Wrench's form
// designer made ~19 of them: each a full relayout of the window's 673 nodes
// until a flush with unchanged inputs became a no-op.
test("geometry reads relayout only when a layout input changed", () => {
  const surface = requireFixture(
    kit.MakeSurface(400, 200),
    "skia-flush-skip.test.ts:23: expected kit.MakeSurface(400, 200)",
  );
  const text = new SkiaText(kit, { ui: face });
  const renderer = new SkiaWidgetRenderer();
  const child = new Box().flow("column").w(40).h(20);
  const handle = new Box().flow("column").w(8).h(8).opacity(0).pointerEvents("none");
  const root = new Box().flow("column").w(200).h(100).child(child).child(handle);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      metrics: {
        viewportWidth: 400,
        viewportHeight: 200,
        containingWidth: 400,
        containingHeight: 200,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  try {
    const tree = renderer.tree(root.id);
    let relayouts = 0;
    const flush = tree.layout.flush.bind(tree.layout);
    tree.layout.flush = (...args) => {
      relayouts++;
      flush(...args);
    };
    tree.rect(child.id);
    relayouts = 0;
    for (let i = 0; i < 5; i++) tree.rect(child.id);
    expect(relayouts).toBe(0);

    // Re-sending current paint is not a change either.
    renderer.apply(tree, [
      { type: "paint", id: handle.id, changes: { opacity: 0, pointerEvents: "none" } },
    ]);
    tree.rect(child.id);
    expect(relayouts).toBe(0);

    // A real change relays out once, and the read sees it.
    renderer.apply(tree, [
      { type: "layout", id: child.id, changes: { height: { unit: "px", value: 30 } } },
    ]);
    expect(tree.rect(child.id).bottom - tree.rect(child.id).top).toBe(30);
    expect(relayouts).toBe(1);

    // So does interaction state the layout reads (hover/press paint).
    tree.pressed = child.id;
    tree.rect(child.id);
    tree.rect(child.id);
    expect(relayouts).toBe(2);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
