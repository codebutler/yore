import { required as requireFixture } from "../../std/testing/required.ts";
// A window's painted extents are brought up to date for what changed rather
// than walked again (updateScrollFreePaintExtents), and its paint index is
// patched with them: a windowed list's turnover costs its rows, not the
// window. Both must equal a fresh walk after every kind of change, and each
// partial repaint must draw exactly what a full paint draws.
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
import { themePalette } from "../theme-palette.ts";
import { scrollFreePaintExtents, updateScrollFreePaintExtents } from "./paint-extent.ts";
import { PaintExtentIndex } from "./paint-extent-index.ts";
import type { WidgetId } from "./types.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

/** Each row's badge, placed outside the row's own box. */
const badges = new WeakMap<Box, Box>();

function row(i: number): Box {
  const badge = new Box()
    .absolute()
    .left(150)
    .top(-6)
    .w(30)
    .h(10)
    .background(Color.rgb(200, 60, 40));
  const box = new Box()
    .relative()
    .flexRow()
    .h(22)
    .flexNone()
    .padX(4)
    .background(i % 2 ? Color.rgb(240, 240, 250) : Color.rgb(250, 245, 235))
    .children([
      new Box()
        .w(14)
        .h(14)
        .flexNone()
        .background(Color.rgb((i * 37) % 255, 90, 160)),
      new Text(`Row ${String(i)}`),
      badge,
    ]);
  badges.set(box, badge);
  return box;
}

test("updated extents and a patched paint index match a fresh walk and a full paint", async () => {
  const surface = requireFixture(kit.MakeSurface(420, 320), "expected a surface");
  const text = new SkiaText(kit, { ui: face, mono: face, code: face });
  const renderer = new SkiaWidgetRenderer();
  let next = 0;
  let rows = Array.from({ length: 14 }, () => row(next++));
  const content = new Box().flexCol().flexNone().children(rows);
  const scroller = new Box()
    .w(260)
    .h(180)
    .scrollY()
    .background(Color.rgb(255, 255, 255))
    .child(content);
  const stage = new Box()
    .flexCol()
    .p(8)
    .children([new Text("Extents"), scroller]);
  const root = new Window({ frame: { name: "Extents", width: 320, height: 260 } }).child(stage);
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
  const pixels = () => {
    surface.getCanvas().clear(kit.TRANSPARENT);
    renderer.draw(tree);
    return requireFixture(
      surface.getCanvas().readPixels(0, 0, {
        width: 420,
        height: 320,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Premul,
        colorSpace: kit.ColorSpace.SRGB,
      }),
      "expected pixels",
    );
  };
  // The extents brought up to date across each change, as the tree does:
  // what the scene log names and every node whose scroll-free box is a new
  // one. They must equal a fresh walk.
  mounted.flush();
  tree.flush();
  let extents = scrollFreePaintExtents(tree.scene, tree.layout);
  let revision = tree.scene.revision;
  let laid = new Map<WidgetId, unknown>();
  const remember = () => {
    laid = new Map();
    tree.scene.walk((node) => {
      if (tree.layout.has(node.id)) laid.set(node.id, tree.layout.scrollFree(node.id));
    });
  };
  remember();
  const expectFreshExtents = (step: string) => {
    mounted.flush();
    tree.flush();
    const dirty = new Set(tree.scene.changesSince(revision) ?? []);
    for (const [id, was] of laid)
      if (!tree.layout.has(id) || tree.layout.scrollFree(id) !== was) dirty.add(id);
    extents = updateScrollFreePaintExtents(tree.scene, tree.layout, extents, dirty).extents;
    const fresh = scrollFreePaintExtents(tree.scene, tree.layout);
    const differing: WidgetId[] = [];
    for (const id of new Set([...fresh.map.keys(), ...extents.map.keys()]))
      if (JSON.stringify(fresh.map.get(id)) !== JSON.stringify(extents.map.get(id)))
        differing.push(id);
    expect({ step, dirty: dirty.size > 0, differing }).toEqual({
      step,
      dirty: true,
      differing: [],
    });
    revision = tree.scene.revision;
    remember();
  };
  /** What `index` answers for every parent and every 64 px tile of the
   *  window (and the tiles' quarters): what a partial repaint culls with. */
  const answers = (index: PaintExtentIndex) => {
    const result: Record<string, readonly WidgetId[] | null> = {};
    tree.scene.walk((node) => {
      if (node.children.length === 0) return;
      for (const size of [64, 32])
        for (let top = 0; top < 320; top += size)
          for (let left = 0; left < 420; left += size)
            result[`${String(node.id)}@${String(left)},${String(top)}/${String(size)}`] =
              index.children(tree.scene, node.id, {
                left,
                top,
                right: left + size,
                bottom: top + size,
                width: size,
                height: size,
              });
    });
    return result;
  };
  /** A frame drawn from the window's raster equals a full paint, and its
   *  cull index was patched in place (`index`, the one before the change;
   *  null where the frame records in full) to answer as one built afresh. */
  const expectExactFrame = (step: string, index: PaintExtentIndex | null) => {
    expectFreshExtents(step);
    const partial = pixels();
    const patched = tree.pictureIndex;
    expect({ step, patched: patched !== null && patched === index }).toEqual({
      step,
      patched: index !== null,
    });
    if (patched) {
      const fresh = new PaintExtentIndex(
        tree.scene,
        scrollFreePaintExtents(tree.scene, tree.layout).map,
      );
      expect({ step, answers: answers(patched) }).toEqual({ step, answers: answers(fresh) });
    }
    tree.invalidate();
    const full = pixels();
    // Where the frames differ, so a failure says what was left unpainted.
    let differing: { left: number; top: number; right: number; bottom: number } | null = null;
    for (let i = 0; i < full.length; i++)
      if (partial[i] !== full[i]) {
        const x = (i >> 2) % 420,
          y = Math.floor((i >> 2) / 420);
        differing = differing
          ? {
              left: Math.min(differing.left, x),
              top: Math.min(differing.top, y),
              right: Math.max(differing.right, x + 1),
              bottom: Math.max(differing.bottom, y + 1),
            }
          : { left: x, top: y, right: x + 1, bottom: y + 1 };
      }
    expect({ step, differing }).toEqual({ step, differing: null });
    pixels();
  };
  try {
    // The retained extent snapshot follows a full frame, on a timer.
    const settle = async () => {
      for (let i = 0; i < 3; i++) {
        pixels();
        await Bun.sleep(1);
      }
    };
    root.reveal(false);
    await settle();
    const steps: Array<[string, () => void]> = [
      [
        "turnover",
        () => {
          rows = [...rows.slice(2), row(next++), row(next++)];
          content.replaceChildren(rows);
        },
      ],
      [
        // The list grows: its scroller's thumb shortens while the
        // scroller's own node stays the same.
        "append rows",
        () => {
          const added = [row(next++), row(next++)];
          rows = [...rows, ...added];
          content.children(added);
        },
      ],
      // No box moves: only the badge's own entry and its ancestors' change.
      [
        "hide a badge",
        () => {
          const at = rows[4];
          if (at) badges.get(at)?.hidden(true);
        },
      ],
      ["hide a row", () => rows[3]?.hidden(true)],
      ["show it again", () => rows[3]?.hidden(false)],
      ["resize a row", () => rows[5]?.h(40)],
      ["move a row", () => rows[6]?.translate(12, 0)],
      ["move it back", () => rows[6]?.translate(0, 0)],
      [
        "scroll and turn over",
        () => {
          scroller.scrollTo(0, 37);
          rows = [row(next++), ...rows.slice(0, -1)];
          content.replaceChildren(rows);
        },
      ],
      ["recolour a badge", () => rows[1]?.background(Color.rgb(20, 160, 60))],
    ];
    // A transformed node's extent is unbounded: those frames record in full
    // and build the index anew.
    const transformed = new Set(["move a row", "move it back"]);
    for (const [step, change] of steps) {
      const index = tree.pictureIndex;
      change();
      expectExactFrame(step, transformed.has(step) ? null : index);
      await settle();
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
