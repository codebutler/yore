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
// Deliberately conservative in a second way: a window is occluded only when ONE
// opaque window above contains it entirely. Several partial covers are never
// unioned. Both choices fail toward "still presented", which costs frames and
// never shows a stale window.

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

function contains(outer: OcclusionRect, inner: OcclusionRect): boolean {
  return (
    outer.left <= inner.left &&
    outer.top <= inner.top &&
    outer.left + outer.width >= inner.left + inner.width &&
    outer.top + outer.height >= inner.top + inner.height
  );
}

/** For a back-to-front stack, whether each entry is completely hidden. */
export function occludedFlags(entries: readonly OcclusionEntry[]): boolean[] {
  return entries.map((entry, index) => {
    if (!(entry.rect.width > 0) || !(entry.rect.height > 0)) return false;
    for (let above = index + 1; above < entries.length; above++) {
      const cover = entries[above];
      if (cover?.opaque && contains(cover.rect, entry.rect)) return true;
    }
    return false;
  });
}
