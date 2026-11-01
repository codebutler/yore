import type { PaintState, Rect, WidgetId } from "./types.ts";

// The frame's rounded corners, shadow, and 16 px picture gutter cannot
// establish opacity. Damage must stay this far inside the frame itself.
export const OPAQUE_INTERIOR_INSET = 24;

export function declaredOpaqueInteriorReason(
  paint: PaintState,
  backgroundOpacity: number | null,
  dynamicEffect: boolean,
): string | null {
  if ((paint.opacity ?? 1) !== 1) return "opacity";
  if (!paint.background) return "background";
  if (backgroundOpacity !== 1) return "background-alpha";
  if (paint.backgroundInset || paint.transform || paint.motion || paint.animation || dynamicEffect)
    return "root-effect";
  return null;
}

export function insideOpaqueInterior(frame: Rect, damage: readonly Rect[]): boolean {
  return damage.every(
    (rect) =>
      rect.left >= frame.left + OPAQUE_INTERIOR_INSET &&
      rect.top >= frame.top + OPAQUE_INTERIOR_INSET &&
      rect.right <= frame.right - OPAQUE_INTERIOR_INSET &&
      rect.bottom <= frame.bottom - OPAQUE_INTERIOR_INSET,
  );
}

export function intersects(
  a: Pick<Rect, "left" | "top" | "right" | "bottom">,
  b: Pick<Rect, "left" | "top" | "right" | "bottom">,
): boolean {
  return a.left < b.right && a.top < b.bottom && a.right > b.left && a.bottom > b.top;
}

export type AboveRoot = {
  kind: string;
  id: WidgetId;
  visible: boolean;
  bounds: Pick<Rect, "left" | "top" | "right" | "bottom">;
  retained: boolean;
};

/** Only a retained overlay can be replayed over this window's old pixels. */
export function classifyAboveRoots(
  region: Pick<Rect, "left" | "top" | "right" | "bottom">,
  above: readonly AboveRoot[],
): { overlays: WidgetId[]; fallback: string | null } {
  const overlays: WidgetId[] = [];
  for (const root of above) {
    if (!root.visible) continue;
    // A display-list root can paint outside its layout box. Include it even
    // when its box misses this region; the clipped replay remains correct.
    if (root.kind === "application-window") {
      const gutter = 16;
      if (
        !intersects(region, {
          left: root.bounds.left - gutter,
          top: root.bounds.top - gutter,
          right: root.bounds.right + gutter,
          bottom: root.bounds.bottom + gutter,
        })
      )
        continue;
      return { overlays, fallback: `window-occluder:${root.kind}` };
    }
    if (!root.retained) return { overlays, fallback: `overlay-direct:${root.id}|${root.kind}` };
    overlays.push(root.id);
  }
  return { overlays, fallback: null };
}
