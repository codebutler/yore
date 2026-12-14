import { required as requireFixture } from "../../std/testing/required.ts";
// A point hit skips a subtree whose painted extent misses the point
// (SkiaTree.hitBound): the extent holds every border box under a node that
// its clips let through, so pruning by it must find exactly the widget the
// whole walk finds, including a child drawn outside its parent's box and a
// scroller's rows at any offset.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { ScrollPlacement } from "./layout-delta.ts";
import { themePalette } from "../theme-palette.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

function harness() {
  const surface = requireFixture(kit.MakeSurface(420, 320), "expected a surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  const labels = new Map<number, string>();
  const named = <T extends Box | Text>(widget: T, label: string): T => {
    labels.set(widget.id, label);
    return widget;
  };
  const rows = Array.from({ length: 30 }, (_, i) =>
    named(
      new Box()
        .relative()
        .flexRow()
        .h(22)
        .flexNone()
        .padX(4)
        .background(i % 2 ? Color.rgb(240, 240, 250) : Color.rgb(250, 245, 235))
        .children([
          named(
            new Box()
              .w(14)
              .h(14)
              .flexNone()
              .background(Color.rgb(90, 90, 160)),
            `swatch ${String(i)}`,
          ),
          named(new Text(`Row ${String(i)}`), `text ${String(i)}`),
          // Drawn above its own row, over the row before it: outside its
          // parent's box, inside the scroller's.
          named(
            new Box()
              .absolute()
              .left(150)
              .top(-8)
              .w(30)
              .h(12)
              .background(Color.rgb(200, 60, 40)),
            `badge ${String(i)}`,
          ),
        ]),
      `row ${String(i)}`,
    ),
  );
  const scroller = named(
    new Box()
      .w(260)
      .h(180)
      .scrollY()
      .flexCol()
      .padT(10)
      .background(Color.rgb(255, 255, 255))
      .children(rows),
    "scroller",
  );
  const stage = named(
    new Box()
      .flexCol()
      .p(8)
      .children([new Text("Hits"), scroller]),
    "stage",
  );
  const hits: string[] = [];
  const root = new Window({ frame: { name: "Hits", width: 320, height: 260 } }).child(stage);
  root.onWheel((sample) => {
    hits.push(labels.get(sample.id) ?? "other");
    return { type: "consume" };
  });
  root.move(11, 9);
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
        viewportWidth: 420,
        viewportHeight: 320,
        containingWidth: 420,
        containingHeight: 320,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree = renderer.tree(root.frameId());
  /** What a wheel at every third pixel of the window lands on. */
  const sweep = (): string[] => {
    hits.length = 0;
    for (let y = 9; y < 9 + 260; y += 3)
      for (let x = 11; x < 11 + 320; x += 3) renderer.wheel(tree, { x, y, deltaX: 0, deltaY: 0 });
    return [...hits];
  };
  return {
    root,
    renderer,
    tree,
    scroller,
    sweep,
    draw: () => {
      renderer.draw(tree);
    },
    dispose: () => {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("a hit pruned by painted extents lands where the whole walk does", async () => {
  const walked = harness();
  const pruned = harness();
  try {
    // A scroll's frames know every extent (its copy plan reads them); with
    // no frame drawn the hit walks everything.
    for (const each of [walked, pruned]) each.root.reveal(false);
    pruned.draw();
    await Bun.sleep(0); // flush reveal
    pruned.draw();
    await Bun.sleep(0); // the retained extent snapshot + spatial index follow the full frame
    for (const top of [1, 0]) {
      for (const each of [walked, pruned]) each.scroller.scrollTo(0, top);
      pruned.draw();
    }
    expect(walked.tree.hitBound(walked.scroller.id)).toBeNull();
    expect(pruned.tree.hitBound(pruned.scroller.id)).not.toBeNull();
    expect(pruned.tree.hitIndex()).not.toBeNull();
    const expected = walked.sweep();
    // The sweep reaches rows, swatches, text and overflowing badges.
    for (const kind of ["row", "swatch", "text", "badge", "scroller", "stage"])
      expect(expected.some((label) => label.startsWith(kind))).toBe(true);
    let placed = 0;
    ScrollPlacement.onPlace = () => {
      placed++;
    };
    try {
      expect(pruned.sweep()).toEqual(expected);
      expect(placed).toBe(0);
      // Scrolled: the extents are kept as if nothing were scrolled and placed
      // at the current offsets (tested both before and after snapshot indexing).
      for (const each of [walked, pruned]) each.scroller.scrollTo(0, 157);
      pruned.draw();
      expect(pruned.tree.hitBound(pruned.scroller.id)).not.toBeNull();
      const scrolledExpected = walked.sweep();
      expect(pruned.sweep()).toEqual(scrolledExpected);
      await Bun.sleep(0);
      expect(pruned.tree.hitIndex()).not.toBeNull();
      expect(pruned.sweep()).toEqual(scrolledExpected);
      // Point hits carry scroll offsets down the walk without allocating
      // shifted LaidOutNodes for every sibling checked.
      pruned.scroller.scrollTo(0, 160);
      placed = 0;
      for (let y = 9; y < 9 + 260; y += 9)
        for (let x = 11; x < 11 + 320; x += 9) pruned.renderer.pointerHit(pruned.tree, x, y);
      expect(placed).toBe(0);
    } finally {
      ScrollPlacement.onPlace = null;
    }
  } finally {
    walked.dispose();
    pruned.dispose();
  }
});
