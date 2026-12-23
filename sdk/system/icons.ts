// Icon glyph resolution + painting. Single source of truth for "what
// icon does X look like" across the desktop, taskbar, Filer, Quick
// Launch, start menu, properties, and quick look.
//
// A glyph spec is either:
//   - string             → single px-icon class (e.g. 'px-folder')
//   - { base, overlay? } → base px-icon + optional corner overlay
//                          (the classic Mac "doc with creator badge" look)
//   - { base, inside? }  → base shape (typically px-folder) + a smaller
//                          icon centered INSIDE the base. Used for
//                          Library subfolders so /Home/Library/mail
//                          reads as "folder containing the mail app".
//                          `inside` and `overlay` are independent — a
//                          spec can carry both.
//   - { img }            → raster <img> (e.g. /Work, /Projects logos).
//                          Gets the .yore-blueprint-img class so the
//                          shared filter in base.css tints it to match
//                          the chrome — renderers never apply that
//                          filter themselves.
//   - { avatarImg }      → raster <img> rendered as-is, no tint filter.
//                          For full-color portraits / identicons that
//                          need to keep their own colors (e.g. Buzz
//                          IM-window icons).
//   - { fileImg }        → raster FILE icon (a real extracted icon —
//                          classic Mac ICN#/icl8, PE .ico), rendered
//                          as-is with image-rendering: pixelated so a
//                          32×32 sprite upscales chunky, not blurry.
//                          Produced by VFS plugins via type-detect.
//   - null               → caller's fallback runs instead
//
// Three resolver entry points cover every input shape:
//
//   glyphForEntry(entry)    sync — in-hand VFS entry. Most common.
//                           Aliases are NOT chased; pass entry.target
//                           to glyphForPath if you want the target's
//                           glyph instead.
//   glyphForApp(appId)      sync — registry app id → launcher glyph.
//   glyphForPath(path)      async — stats the VFS path, chases alias
//                           chains, returns the resolved entry's glyph.
//                           Use when you have a path string but no
//                           entry in hand (Filer titlebar, etc.).
//
// paintGlyph(container, spec) stamps the spec into a DOM container.

import { APPS, iconForType } from "./apps.ts";
import { stat as vfsStat, resolveAlias } from "./files.ts";
import type { GlyphSpec } from "../platform/renderer/glyph-contract.ts";

export type { GlyphComposite, GlyphIcon, GlyphSpec } from "../platform/renderer/glyph-contract.ts";

import {
  glyphFromName,
  resolveEntryGlyph,
  GENERIC_GLYPH,
  type GlyphEntry,
} from "./icons/policy.ts";
export { glyphFromName, fileIconForGlyph } from "./icons/policy.ts";
const glyphIcon = glyphFromName;
export function glyphForEntry(entry: GlyphEntry | null | undefined): GlyphSpec | null {
  const appId = entry?.type === "app" ? entry.appId : undefined;
  const picture = typeof appId === "string" ? appPictures.get(appId) : undefined;
  return picture ?? resolveEntryGlyph(entry, iconForType(entry?.type));
}

/** The icons of apps that brought pictures of their own (other programs on a
 *  Linux desktop), by app id. */
const appPictures = new Map<string, GlyphSpec>();

/**
 * Gives the app `appId` a picture for its icon, or takes it back (null).
 *
 * For a platform's own programs: this module is no Wren service, and a Wren
 * program names its glyph.
 */
export function setAppPicture(appId: string, picture: GlyphSpec | null): void {
  if (picture) appPictures.set(appId, picture);
  else appPictures.delete(appId);
}

// Launcher glyph for a registry app id. Returns null for unknown ids
// or apps that don't declare an icon.
export function glyphForApp(appId: string): GlyphSpec | null {
  if (!appId) return null;
  const picture = appPictures.get(appId);
  if (picture) return picture;
  const icon = APPS[appId]?.icon;
  return icon ? glyphIcon(icon) : null;
}

// Async glyph for a VFS path. Stats the path, follows alias chains, then
// resolves through glyphForEntry — the ONE resolution core, so a path and an
// in-hand entry always produce the same glyph. A broken alias chain resolves
// the alias entry itself (its own icon, else the generic default). Returns
// null only when the path doesn't resolve to an entry at all.
export async function glyphForPath(path: string) {
  const entry = await vfsStat(path).catch(() => null);
  if (!entry) return null;
  if (entry.type === "alias") {
    const target = await resolveAlias(path).catch(() => null);
    return glyphForEntry(target || entry);
  }
  return glyphForEntry(entry);
}

// Progressive upgrade for `file` entries: identify content through the
// detection chain (type-detect.js — VFS plugins first, then libmagic; async
// + cached) and repaint the container once known. Two tiers:
//   - a plugin's RASTER icon ({ fileImg } — the file's real extracted icon)
//     beats whatever class glyph is currently painted;
//   - a class-glyph detection (mime-family icon) only upgrades the plain
//     generic px-file glyph — it never stomps a stored/curated icon.
// Aliases are chased to their target: an alias to a classic-Mac app or a
// Windows executable shows the TARGET's real extracted icon (the container
// keeps its own alias badge). Detection runs against the resolved target
// file, so the alias's own generic px-file glyph is replaced in place.
// Fire-and-forget — callers paint the sync glyph first, this swaps it in
// place when detection lands. type-detect is dynamically imported so the
// WASI host stays out of the desktop's eager boot graph.
/** Resolve the same progressive file-type upgrade without exposing or
 *  retaining a browser element. Retained glyph widgets use this value-only
 *  form and update their opaque glyph spec in place. */
export function upgradeGlyphSpecWhenDetected(
  entry: GlyphEntry | null | undefined,
  apply: (spec: GlyphSpec) => void,
) {
  if (!entry) return;
  if (entry.type === "alias") {
    if (!entry.path) return;
    resolveAlias(entry.path)
      .then((target) => {
        if (target && target.type === "file") runDetectionUpgrade(target, apply);
      })
      .catch(() => {});
    return;
  }
  if (entry.type !== "file") return;
  runDetectionUpgrade(entry, apply);
}

/** What a file is by its first bytes; null for a neighbor's, which a folder's
 *  icons do not fetch. */
async function detected(entry: GlyphEntry) {
  const { onNeighbor } = await import("./files/internal/neighbor-files.ts");
  if (entry.path && (await onNeighbor(entry.path))) return null;
  const { detectEntry } = await import("./files/internal/type-detect.ts");
  return detectEntry(entry);
}

// Run the detection chain against a concrete `file` entry and repaint the
// container in place when it lands. `isGeneric` is read from the entry's own
// sync glyph so a mime-family class glyph only replaces the plain px-file
// default — a raster extracted icon always wins.
function runDetectionUpgrade(entry: GlyphEntry, apply: (spec: GlyphSpec) => void) {
  const isGeneric = glyphForEntry(entry) === GENERIC_GLYPH;
  detected(entry)
    .then((det) => {
      if (!det?.icon) return;
      const isRaster = typeof det.icon === "object" && det.icon.fileImg;
      if (!isRaster && !isGeneric) return; // class glyphs don't stomp curated icons
      if (typeof det.icon === "string") {
        const icon = glyphIcon(det.icon);
        if (icon) apply(icon);
      } else if (typeof det.icon === "object") apply(det.icon);
    })
    .catch(() => {});
}
