// A node's own painting changed (#2026): the window's cached raster is
// repainted inside that node's extent only, skipping every subtree that
// cannot reach it, and comes out exactly as a full paint does.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Color } from "../../std/color.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Window, windowSystem } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTree } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import type { PaintCull } from "./paint-extent.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const face = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

// A 4×4 mask: a diagonal of opaque pixels.
const maskSurface = kit.MakeSurface(4, 4)!;
const ink = new kit.Paint();
ink.setColor(kit.BLACK);
maskSurface.getCanvas().clear(kit.TRANSPARENT);
for (let i = 0; i < 4; i++) maskSurface.getCanvas().drawRect(kit.LTRBRect(i, i, i + 1, i + 1), ink);
const maskImage = maskSurface.makeImageSnapshot();
const maskBytes = maskImage.encodeToBytes()!;
maskImage.delete();
ink.delete();
maskSurface.dispose();

test("a mask that arrives repaints its own extent, exactly as a full paint would", async () => {
  // Tiles in a scroller (some outlined, some shadowed, all masked), a label
  // and a rotated tile, whose damage cannot be bounded and repaints whole.
  const tiles = Array.from({ length: 24 }, (_, i) => {
    const tile = new Box()
      .w(28)
      .h(28)
      .flexNone()
      .m(4)
      .foreground(Color.rgb(20, 40, 200))
      .background(Color.rgb(240, 240, 250))
      .mask(`tile-${i}.png`);
    if (i % 5 === 0) tile.outline(Color.rgb(200, 0, 0), 2, 2);
    if (i % 7 === 0) tile.shadow(Color.rgb(0, 0, 0), 2, 3, 6, 1);
    return tile;
  });
  const grid = new Box().flexRow().wrap().h(150).scrollY().children(tiles);
  const label = new Text("Damage repaint");
  const rotated = new Box()
    .w(30)
    .h(30)
    .rotate(20)
    .foreground(Color.rgb(0, 120, 0))
    .mask("rotated.png");
  const content = new Box()
    .flexCol()
    .p(6)
    .children([label, grid, new Box().flexRow().child(rotated)]);
  const root = new Window({ frame: { name: "Damage", width: 320, height: 260 } }).child(content);
  const surface = kit.MakeSurface(400, 320)!;
  const text = new SkiaText(kit, { ui: face, mono: face });
  const renderer = new SkiaWidgetRenderer();
  const pending = new Map<string, () => void>();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    reducedMotion: true,
    assets: {
      read: (path: string) =>
        new Promise<Uint8Array>((resolve) => pending.set(path, () => resolve(maskBytes))),
    },
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 400,
        viewportHeight: 320,
        containingWidth: 400,
        containingHeight: 320,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const tree: SkiaTree = renderer.tree(windowSystem(root).frameId());
  const culls: Array<PaintCull | undefined> = [];
  const paint = tree.painter.paint.bind(tree.painter);
  tree.painter.paint = (canvas, scene, layout, sliders, progress, cull) => {
    culls.push(cull);
    return paint(canvas, scene, layout, sliders, progress, cull);
  };
  const pixels = () => {
    surface.getCanvas().clear(kit.TRANSPARENT);
    renderer.draw(tree);
    const image = surface.makeImageSnapshot();
    try {
      return image.readPixels(0, 0, {
        width: 400,
        height: 320,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Premul,
        colorSpace: kit.ColorSpace.SRGB,
      })!;
    } finally {
      image.delete();
    }
  };
  const arrive = async (path: string) => {
    pending.get(path)!();
    pending.delete(path);
    // The decode and the renderer's notification are asynchronous.
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  try {
    root.reveal(false);
    pixels();
    // Whatever settles asynchronously after mounting, then a settled
    // picture to repaint into.
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    pixels();
    pixels();
    expect(pending.size).toBe(25);
    let partial = 0;
    // Arriving removes each one from `pending`: iterate a copy.
    const paths = Array.from(pending.keys());
    for (const path of paths) {
      culls.length = 0;
      await arrive(path);
      const repainted = pixels();
      if (culls.some((cull) => cull !== undefined)) partial++;
      // The same frame, painted whole.
      tree.invalidate();
      culls.length = 0;
      const full = pixels();
      expect(culls.every((cull) => cull === undefined)).toBe(true);
      expect({ path, same: Buffer.compare(repainted, full) === 0 }).toEqual({ path, same: true });
    }
    // Every tile repainted in part; the rotated one could not be bounded.
    expect(partial).toBe(24);
    rotated.hidden();
    mounted.flush();
    tree.invalidate();
    pixels();
    pixels();
    pixels();
    await new Promise((resolve) => setTimeout(resolve, 0));
    // A text patch changes both scene and layout revisions while the rest of
    // this bounded window keeps its pixels.
    culls.length = 0;
    label.text("Damage changed");
    mounted.flush();
    const changed = pixels();
    expect(culls.some((cull) => cull !== undefined)).toBe(true);
    tree.invalidate();
    expect(Buffer.compare(changed, pixels())).toBe(0);
    // Removing a subtree releases masks even though the change log need only
    // name its former parent at the start of the batch.
    content.replaceChildren([label]);
    mounted.flush();
    expect(tree.maskSources.size).toBe(0);
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});
