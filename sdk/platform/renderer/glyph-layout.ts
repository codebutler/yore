import type { CanvasPixels } from "./canvas-values-contract.ts";
import type { BorderState, GlyphState, Rect, ThemeColor } from "./types.ts";

export const GLYPH_DEFAULTS = {
  box: 28,
  icon: 24,
  overlay: 12,
  overlayOffset: -2,
  badge: 9,
  insideRatio: 0.45,
  insideTop: 0.55,
  accent: 0.85,
  /** The window-coloured halo around an overlay, in px. */
  overlayHalo: 1,
  /** The subtle offset shadow an icon can opt into. */
  shadowOffset: 1,
  shadowBlur: 0.6,
} as const;

export function glyphMetrics(glyph: GlyphState) {
  const value = glyph.metrics;
  return {
    ...value,
    overlay: value.overlay ?? GLYPH_DEFAULTS.overlay,
    overlayOffset: value.overlayOffset ?? GLYPH_DEFAULTS.overlayOffset,
    inside: value.inside ?? value.icon * GLYPH_DEFAULTS.insideRatio,
    badge: value.badge ?? GLYPH_DEFAULTS.badge,
    accent: value.accent ?? GLYPH_DEFAULTS.accent,
  };
}

// These folder fronts have their own tiny emblems drawn into the sprite.
// Preserve arbitrary custom inside icons on an unmarked folder.
const folderEmblems = new Set([
  "avatar-square",
  "book-open",
  "briefcase",
  "bug",
  "calendar-2",
  "cloud",
  "contact",
  "cpu",
  "easel",
  "file-text",
  "gamepad",
  "globe",
  "grid-2x2",
  "home",
  "image",
  "library",
  "mail",
  "moon",
  "music",
  "power",
  "save",
  "settings-cog",
  "sticker",
  "sync",
  "toolcase",
  "users",
  "video",
  "zap",
]);
export function lagoonFolder(glyph: GlyphState) {
  const spec = glyph.spec;
  if (
    !spec ||
    typeof spec === "string" ||
    spec.base !== "px-folder" ||
    !spec.inside ||
    glyphRaster(glyph)
  )
    return;
  const key = spec.inside.slice(3);
  const emblem = key === "library-2" ? "library" : key === "gallery-thumbnails" ? "image" : key;
  const integrated = folderEmblems.has(emblem);
  return {
    asset: `img/icons/yore/lagoon-folder-${integrated ? emblem : "plain"}.svg`,
    integrated: integrated || key === "folder",
  };
}

/** Fit a custom symbol into the blank front panel on the 24px grid.
 * List rows can request an inside icon as large as the entire folder. */
export function lagoonFolderInset(iconSize: number, rect: Rect): Rect {
  const size = Math.min(rect.width, (iconSize * 9) / 24);
  const left = rect.left + (rect.width - size) / 2;
  const top = rect.top + (rect.height - size) / 2 + (iconSize * 2.5) / 24;
  return { left, top, right: left + size, bottom: top + size, width: size, height: size };
}

export const LAGOON_SHARED_BADGE = "img/icons/yore/lagoon-shared-badge.svg";

export function glyphIconLayers(glyph: GlyphState, bounds: Rect) {
  const metrics = glyphMetrics(glyph);
  const box = (left: number, top: number, size: number): Rect => ({
    left,
    top,
    right: left + size,
    bottom: top + size,
    width: size,
    height: size,
  });
  const centered = (size: number, y = 0.5) =>
    box(bounds.left + (bounds.width - size) / 2, bounds.top + bounds.height * y - size / 2, size);
  const spec = glyph.spec;
  const layers: { icon: string; role: "base" | "inside" | "overlay"; rect: Rect }[] = [];
  if (!spec) return layers;
  if (typeof spec === "string")
    return [{ icon: spec, role: "base" as const, rect: centered(metrics.icon) }];
  const isRaster = Boolean(spec.img || spec.avatarImg || spec.fileImg || spec.pixels);
  if (!isRaster && spec.base) {
    layers.push({ icon: spec.base, role: "base", rect: centered(metrics.icon) });
  }
  if (!isRaster && spec.inside) {
    layers.push({
      icon: spec.inside,
      role: "inside",
      rect: centered(metrics.inside, GLYPH_DEFAULTS.insideTop),
    });
  }
  if (spec.overlay)
    layers.push({
      icon: spec.overlay,
      role: "overlay",
      rect: box(
        bounds.right - metrics.overlayOffset - metrics.overlay,
        bounds.bottom - metrics.overlayOffset - metrics.overlay,
        metrics.overlay,
      ),
    });
  return layers;
}

export function glyphRaster(
  glyph: GlyphState | undefined,
): { source: string | CanvasPixels; blueprint: boolean } | null {
  const spec = glyph?.spec;
  if (!spec || typeof spec === "string") return null;
  if (spec.img) return { source: spec.img, blueprint: true };
  const source = spec.avatarImg || spec.fileImg || spec.pixels;
  return source ? { source, blueprint: false } : null;
}

export const GLYPH_BADGE_ASSETS = {
  alias: "img/icons/yore/alias-badge.svg",
  aliasDark: "img/icons/yore/alias-badge-dark.svg",
  shared: "img/icons/hackernoon/solid/share-solid.svg",
  syncing: "img/icons/pixelarticons/v1/sync.svg",
} as const;

/** The alias/shared/syncing badge's chrome, in both renderers: a window-
 *  coloured box with a 1px border pinned to the glyph's lower-left corner
 *  (`overlayOffset` out), the symbol `symbolInset` px inside its outer edge
 *  (the border plus a pixel of padding). `metrics.badge` is the box's
 *  content size. */
export const GLYPH_BADGE_CHROME = {
  background: { token: "window" },
  border: { width: 1, pattern: "solid", color: { token: "foreground", opacity: 0.7 } },
  symbol: { token: "foreground", opacity: 1 },
  symbolInset: 2,
} as const satisfies {
  background: ThemeColor;
  border: BorderState;
  symbol: ThemeColor;
  symbolInset: number;
};

export function glyphBadge(glyph: GlyphState, bounds: Rect) {
  const kind = glyph.isAlias
    ? "alias"
    : glyph.isSyncing
      ? "syncing"
      : glyph.isShared
        ? "shared"
        : null;
  if (!kind) return null;
  const metrics = glyphMetrics(glyph);
  const { border, symbolInset } = GLYPH_BADGE_CHROME;
  const size = metrics.badge + 2 * border.width;
  const left = bounds.left + metrics.overlayOffset;
  const top = bounds.bottom - metrics.overlayOffset - size;
  const box: Rect = {
    left,
    top,
    right: left + size,
    bottom: top + size,
    width: size,
    height: size,
  };
  const symbolSize = Math.max(0, size - 2 * symbolInset);
  const symbol: Rect = {
    left: left + symbolInset,
    top: top + symbolInset,
    right: left + symbolInset + symbolSize,
    bottom: top + symbolInset + symbolSize,
    width: symbolSize,
    height: symbolSize,
  };
  return { kind, asset: GLYPH_BADGE_ASSETS[kind], box, symbol };
}

export const GLYPH_SYNC_PERIOD_MS = 1200;
