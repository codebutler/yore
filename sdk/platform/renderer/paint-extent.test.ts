import { expect, test } from "bun:test";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { RetainedScene } from "./retained-scene.ts";
import { SceneLayout } from "./scene-layout.ts";
import { paintExtents } from "./paint-extent.ts";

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
    expect(extents.get(shadowed.id)!.right).toBeGreaterThanOrEqual(
      box(shadowed.id).right + 4 + 1 + 2,
    );
    // An outline by its offset and width.
    expect(extents.get(outlined.id)!.left).toBeLessThanOrEqual(box(outlined.id).left - 5);
    // A scroller clips what it holds: wider content stays inside its box.
    expect(extents.get(overflowing.id)!.right).toBeGreaterThan(box(scroller.id).right);
    expect(extents.get(scroller.id)!.right).toBeLessThanOrEqual(box(scroller.id).right + 2);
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
