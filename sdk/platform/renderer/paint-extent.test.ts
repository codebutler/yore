import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Icon } from "../../gui/internal/widgets/icon.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout } from "./scene-layout.ts";
import { animatedPaintExtent, ownPaintExtent, paintExtents } from "./paint-extent.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { spinMatrix } from "./skia-painter.ts";
import { animationSample } from "./animation-frames.ts";
import type { PaintState } from "./types.ts";
import { glyphBadge, glyphIconLayers } from "./glyph-layout.ts";

const environment = {
  metrics: {
    viewportWidth: 400,
    viewportHeight: 300,
    containingWidth: 400,
    containingHeight: 300,
    fontSize: 14,
    characterWidth: 8,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  },
  typography: { family: "ui", size: 14 },
  measureText: (text: string) => ({ width: text.length * 7, height: 14 }),
};

test("composed glyph extents include oversized layers, filters and badges through unclipped parents", () => {
  const icon = new Icon(
    { base: "px-folder", inside: "px-mail", overlay: "px-play" },
    {
      box: 16,
      icon: 40,
      inside: 50,
      overlay: 32,
      overlayOffset: -12,
      badge: 36,
      isSyncing: true,
      shadow: Color.rgb(0, 0, 0),
    },
  );
  const parent = new Box().w(16).h(16).child(icon);
  const root = new Box().w(100).h(100).child(parent);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const item = layout.get(icon.id);
    const glyph = requireFixture(
      scene.get(icon.id).state.content.glyph,
      "paint-extent.test.ts:49: expected scene.get(icon.id).state.content.glyph",
    );
    const extents = paintExtents(scene, layout);
    const own = requireFixture(
      ownPaintExtent(scene, layout, icon.id),
      "paint-extent.test.ts:51: expected ownPaintExtent(scene, layout, icon.id)",
    );
    expect(own).not.toBeNull();
    expect(extents.get(icon.id)).toEqual(own);
    const badge = requireFixture(
      glyphBadge(glyph, item.contentRect),
      "paint-extent.test.ts:54: expected glyphBadge(glyph, item.contentRect)",
    );
    const reach = [
      ...glyphIconLayers(glyph, item.contentRect).map((layer) => layer.rect),
      badge.box,
    ];
    for (const rect of reach) {
      expect(own.left).toBeLessThanOrEqual(rect.left - 2);
      expect(own.top).toBeLessThanOrEqual(rect.top - 2);
      expect(own.right).toBeGreaterThanOrEqual(rect.right + 2);
      expect(own.bottom).toBeGreaterThanOrEqual(rect.bottom + 2);
    }
    expect(extents.get(parent.id)).toEqual(own);
    // The rotating symbol can reach outside even an unusually large badge.
    const radius = badge.symbol.width / Math.SQRT2;
    expect(own.left).toBeLessThanOrEqual(badge.symbol.left + badge.symbol.width / 2 - radius);
  } finally {
    layout.dispose();
  }
});

test("an extent holds a node's box, what it paints outside it, and what under it is not clipped", () => {
  const shadowed = new Box()
    .w(20)
    .h(20)
    .shadow(Color.rgb(0, 0, 0), 4, 0, 2, 1);
  const outlined = new Box()
    .w(20)
    .h(20)
    .outline(Color.rgb(0, 0, 0), 2, 3);
  const overflowing = new Box().w(200).h(20);
  const scroller = new Box().w(100).h(50).scrollY().child(overflowing);
  const rotated = new Box().w(20).h(20).rotate(15);
  const inRotated = new Box().w(4).h(4);
  rotated.child(inRotated);
  const hidden = new Box().w(20).h(20).hidden();
  const root = new Box()
    .w(400)
    .h(300)
    .flexCol()
    .children([shadowed, outlined, scroller, new Box().child(rotated), hidden]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const extents = paintExtents(scene, layout);
    const box = (id: Parameters<typeof layout.get>[0]) => layout.get(id).rect;
    // A shadow reaches past the box by its offset, spread and blur.
    expect(
      requireFixture(
        extents.get(shadowed.id),
        "paint-extent.test.ts:101: expected extents.get(shadowed.id)",
      ).right,
    ).toBeGreaterThanOrEqual(box(shadowed.id).right + 4 + 1 + 2);
    // An outline by its offset and width.
    expect(
      requireFixture(
        extents.get(outlined.id),
        "paint-extent.test.ts:105: expected extents.get(outlined.id)",
      ).left,
    ).toBeLessThanOrEqual(box(outlined.id).left - 5);
    // A scroller clips what it holds: wider content stays inside its box.
    expect(
      requireFixture(
        extents.get(overflowing.id),
        "paint-extent.test.ts:107: expected extents.get(overflowing.id)",
      ).right,
    ).toBeGreaterThan(box(scroller.id).right);
    expect(
      requireFixture(
        extents.get(scroller.id),
        "paint-extent.test.ts:108: expected extents.get(scroller.id)",
      ).right,
    ).toBeLessThanOrEqual(box(scroller.id).right + 2);
    // A transform cannot be bounded, nor anything under it, nor what holds it.
    expect(extents.get(rotated.id)).toBeNull();
    expect(extents.get(inRotated.id)).toBeNull();
    expect(extents.get(root.id)).toBeNull();
    // A hidden node paints nothing.
    expect(extents.has(hidden.id)).toBe(false);
  } finally {
    layout.dispose();
  }
});

// A node whose own paint cannot pass its box (a square fill and solid
// border on whole units, no text) is bounded by the box itself, with no
// edge pad: a neighbour that only abuts it does not meet it. Anything the
// painter may draw past the edge keeps the pad.
test("an extent is exactly the box when nothing the node draws can pass its edge", () => {
  const fill = Color.rgb(200, 60, 40);
  const square = new Box()
    .w(40)
    .h(20)
    .background(fill)
    .border(Color.rgb(0, 0, 0));
  const bare = new Box().w(40).h(20);
  const rounded = new Box().w(40).h(20).background(fill).rounded(4);
  const fractional = new Box().w(40.5).h(20).background(fill);
  const dashed = new Box()
    .w(40)
    .h(20)
    .border(Color.rgb(0, 0, 0), 1, "dashed");
  const outlined = new Box()
    .w(40)
    .h(20)
    .background(fill)
    .outline(Color.rgb(0, 0, 0), 1, -2);
  const shadowed = new Box()
    .w(40)
    .h(20)
    .background(fill)
    .shadow(Color.rgb(0, 0, 0), 0, 0, 0, 0);
  const text = new Text("Edge");
  const root = new Box()
    .w(400)
    .h(300)
    .flexCol()
    .children([square, bare, rounded, fractional, dashed, outlined, shadowed, text]);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    const extents = paintExtents(scene, layout);
    for (const exact of [square, bare])
      expect({ id: exact.id, extent: extents.get(exact.id) }).toEqual({
        id: exact.id,
        extent: layout.get(exact.id).rect,
      });
    for (const padded of [rounded, fractional, dashed, outlined, shadowed, text]) {
      const box = layout.get(padded.id).rect;
      const extent = requireFixture(extents.get(padded.id), "expected a bounded extent");
      expect({
        id: padded.id,
        padded: extent.left <= box.left - 2 && extent.right >= box.right + 2,
      }).toEqual({
        id: padded.id,
        padded: true,
      });
    }
  } finally {
    layout.dispose();
  }
});

// A display list repaints only an animating node's animated extent each
// frame, so the extent must hold the node's subtree at every instant of its
// loop: sample the loop and map the still extent's corners as the painter
// does (spinMatrix, animationSample's scale and shift about the box).
test("an animated extent holds its subtree at every instant of the loop", () => {
  const animations: NonNullable<PaintState["animation"]>[] = [
    { kind: "attention", durationMs: 1400 },
    { kind: "pulse", durationMs: 1400 },
    { kind: "marquee", durationMs: 2000, steps: 8 },
    { kind: "spin", axis: "z", durationMs: 1000 },
    { kind: "spin", axis: "y", durationMs: 1600, perspective: 80, tiltXDegrees: -12 },
  ];
  for (const animation of animations) {
    // A child that overhangs the animated box: the motion is about the box's
    // centre, not the subtree's.
    const child = new Box().w(30).h(6).flexNone();
    const node = new Box().w(18).h(18).child(child);
    widgetKernel(node).paint({ animation });
    const root = new Box().w(200).h(100).p(40).child(node);
    const scene = new RetainedScene(root.snapshot());
    const layout = new SceneLayout();
    try {
      layout.flush(scene, environment);
      // The map leaves it unbounded; the animated extent bounds it.
      expect(paintExtents(scene, layout).get(node.id)).toBeNull();
      const bound = requireFixture(
        animatedPaintExtent(scene, layout, node.id),
        "paint-extent.test.ts:145: expected animatedPaintExtent(scene, layout, node.id)",
      );
      expect(bound).not.toBeNull();
      const rect = layout.get(node.id).rect;
      expect(layout.get(child.id).rect.right).toBeGreaterThan(rect.right);
      const still = [node.id, child.id].map((id) => layout.get(id).rect);
      const map = (x: number, y: number, turn: number): [number, number] => {
        if (animation.kind === "spin") {
          const m = spinMatrix(animation, rect, turn);
          const w = m[6] * x + m[7] * y + m[8];
          return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
        }
        const sample = animationSample(animation, turn * animation.durationMs);
        const scale = sample.scale ?? 1;
        const cx = (rect.left + rect.right) / 2,
          cy = (rect.top + rect.bottom) / 2;
        return [
          cx + (x - cx) * scale + (sample.translateX ?? 0) * rect.width,
          cy + (y - cy) * scale,
        ];
      };
      const inside = ([x, y]: [number, number]) =>
        x >= bound.left && x <= bound.right && y >= bound.top && y <= bound.bottom;
      for (let step = 0; step < 64; step++)
        for (const box of still)
          for (const [x, y] of [
            [box.left, box.top],
            [box.right, box.top],
            [box.left, box.bottom],
            [box.right, box.bottom],
          ] as const)
            expect([animation.kind, inside(map(x, y, step / 64))]).toEqual([animation.kind, true]);
    } finally {
      layout.dispose();
    }
  }
});

test("an animation under a transformed or animated ancestor has no animated extent", () => {
  const inner = new Box().w(10).h(10);
  widgetKernel(inner).paint({ animation: { kind: "spin", axis: "z", durationMs: 1000 } });
  const outer = new Box().w(30).h(30).rotate(10).child(inner);
  const hidden = new Box().w(10).h(10).hidden();
  widgetKernel(hidden).paint({ animation: { kind: "pulse", durationMs: 1000 } });
  const root = new Box().w(200).h(100).child(outer).child(hidden);
  const scene = new RetainedScene(root.snapshot());
  const layout = new SceneLayout();
  try {
    layout.flush(scene, environment);
    expect(animatedPaintExtent(scene, layout, inner.id)).toBeNull();
    expect(animatedPaintExtent(scene, layout, hidden.id)).toBeUndefined();
  } finally {
    layout.dispose();
  }
});
