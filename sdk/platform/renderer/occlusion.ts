import { itemAt } from "../../std/array.ts";
// Window occlusion — which windows of a back-to-front stack cannot be seen.
//
// Pure geometry, no DOM (bun-tested). The compositor feeds it what it drew.
//
// Transparency is the whole difficulty: a window on top may be translucent,
// have rounded corners, or carry a canvas whose pixels have alpha. The rule is
// Wayland's `wl_surface.set_opaque_region`: nobody inspects pixels, a cover
// counts only where it is DECLARED opaque, and the default is "occludes
// nothing". Here the declaration is one boolean for the whole frame rect, so a
// window with any doubt about it reports `opaque: false`.
//
// Covers are unioned: what is left of a window after subtracting every opaque
// rect above it is its visible region, and an empty remainder is occlusion.
// Exact rectangle subtraction, so a one-pixel gap between two covers keeps the
// window presented. The remainder is capped (see MAX_FRAGMENTS); past the cap
// the answer is "still presented". Every doubt fails that way, which costs
// frames and never shows a stale window.

export interface OcclusionRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface OcclusionEntry {
  readonly rect: OcclusionRect;
  /** Every pixel of `rect` is drawn fully opaque. */
  readonly opaque: boolean;
}

/** A window whose visible remainder shatters past this is called visible. */
const MAX_FRAGMENTS = 64;

/** `rect` minus `cover`, as up to four non-overlapping rects. */
function subtract(rect: OcclusionRect, cover: OcclusionRect): OcclusionRect[] {
  const left = Math.max(rect.left, cover.left);
  const top = Math.max(rect.top, cover.top);
  const right = Math.min(rect.left + rect.width, cover.left + cover.width);
  const bottom = Math.min(rect.top + rect.height, cover.top + cover.height);
  if (left >= right || top >= bottom) return [rect]; // no overlap
  const out: OcclusionRect[] = [];
  const rectRight = rect.left + rect.width;
  const rectBottom = rect.top + rect.height;
  if (top > rect.top)
    out.push({ left: rect.left, top: rect.top, width: rect.width, height: top - rect.top });
  if (bottom < rectBottom)
    out.push({ left: rect.left, top: bottom, width: rect.width, height: rectBottom - bottom });
  if (left > rect.left)
    out.push({ left: rect.left, top, width: left - rect.left, height: bottom - top });
  if (right < rectRight)
    out.push({ left: right, top, width: rectRight - right, height: bottom - top });
  return out;
}

/** For a back-to-front stack, whether each entry is completely hidden. */
export function occludedFlags(entries: readonly OcclusionEntry[]): boolean[] {
  return entries.map((entry, index) => {
    if (!(entry.rect.width > 0) || !(entry.rect.height > 0)) return false;
    let visible: OcclusionRect[] = [entry.rect];
    for (let above = index + 1; above < entries.length && visible.length > 0; above++) {
      const cover = itemAt(entries, above);
      if (!cover?.opaque) continue;
      visible = visible.flatMap((part) => subtract(part, cover.rect));
      if (visible.length > MAX_FRAGMENTS) return false;
    }
    return visible.length === 0;
  });
}

/** What of `rect` no cover lies over, as rects that do not overlap. */
export function uncoveredParts(
  rect: OcclusionRect,
  covers: readonly OcclusionRect[],
): OcclusionRect[] {
  let parts = [rect];
  for (const cover of covers) parts = parts.flatMap((part) => subtract(part, cover));
  return parts;
}
