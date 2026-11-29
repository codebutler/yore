import type { SkiaTree } from "../../../../sdk/platform/renderer/skia-renderer.ts";
import type { WidgetId } from "../../../../sdk/platform/renderer/types.ts";

export interface AssetReadiness {
  readonly id: number;
  readonly kind: "mask" | "image";
  readonly source: string;
  readonly ready: boolean;
}

export interface AssetWaitReceipt {
  readonly readyAtPresentedFrames: number;
  readonly afterPresentedFrames: number;
  readonly requiredAssets: number;
}

/** Parsed SVG dimensions alone cannot paint: masks need actual backing. */
export function maskReady(entry: { readonly mask: unknown } | undefined): boolean {
  return entry?.mask != null;
}

export function intersects(
  box: { left: number; top: number; right: number; bottom: number },
  clip: { left: number; top: number; width: number; height: number },
): boolean {
  return (
    box.right > clip.left &&
    box.left < clip.left + clip.width &&
    box.bottom > clip.top &&
    box.top < clip.top + clip.height
  );
}

/** Test diagnostics only; reads the same decoded backing the real painter uses. */
export function visibleAssets(tree: SkiaTree, width: number, height: number): AssetReadiness[] {
  if (!tree.visible) return [];
  tree.flush();
  const assets: AssetReadiness[] = [];
  tree.scene.walkPaintOrder((node) => {
    const mask = node.state.paint.maskImage;
    const image = tree.imageSources.get(node.id);
    if (!mask && !image) return;
    if (!tree.layout.has(node.id)) return;
    if (!intersects(tree.visualRect(node.id), { left: 0, top: 0, width, height })) return;
    for (let id: WidgetId | null = node.id; id !== null; id = tree.scene.get(id).parent) {
      const item = tree.layout.get(id);
      if (item.layout.hidden || item.paint.visibility === "hidden" || item.paint.opacity === 0)
        return;
      if (
        id !== node.id &&
        tree.scene.get(id).state.interactions.scroll &&
        !intersects(tree.projectedRect(node.id, id), tree.scrollMetrics(id))
      )
        return;
    }
    if (mask)
      assets.push({
        id: node.id,
        kind: "mask",
        source: mask,
        ready: maskReady(tree.masks.cache.ready.get(mask)),
      });
    if (image)
      assets.push({
        id: node.id,
        kind: "image",
        source: typeof image === "string" ? image : "[pixels]",
        ready: tree.images.get(node.id) !== null,
      });
  });
  return assets;
}

export async function waitForAssets(
  maxFrames: number,
  collect: () => readonly AssetReadiness[],
  tick: () => Promise<void>,
  draw: () => void,
  presented: () => number,
): Promise<AssetWaitReceipt> {
  for (let frame = 0; frame < maxFrames; frame++) {
    await tick();
    const required = collect();
    if (!required.length || required.some((asset) => !asset.ready)) continue;
    const before = presented();
    draw();
    const after = collect();
    const afterPresentedFrames = presented();
    if (afterPresentedFrames > before && after.length && after.every((asset) => asset.ready))
      return { readyAtPresentedFrames: before, afterPresentedFrames, requiredAssets: after.length };
  }
  throw new Error(
    `Visible assets did not become paintable and presented within ${String(maxFrames)} frames: ${JSON.stringify(collect())}`,
  );
}
