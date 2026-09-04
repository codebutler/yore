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
//                          Library subfolders so /Home/Library/Mail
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

import { APPS, iconForType } from "./app-registry.ts";
import { stat as vfsStat, resolveAlias } from "./vfs/index.ts";
import { setWidgetGlyphProvider } from "../sdk/platform/renderer/dom-renderer.ts";
import type {
  GlyphComposite,
  GlyphIcon,
  GlyphSpec,
} from "../sdk/platform/renderer/glyph-contract.ts";

export type {
  GlyphComposite,
  GlyphIcon,
  GlyphSpec,
} from "../sdk/platform/renderer/glyph-contract.ts";

// A glyph spec: a `px-*` class string, or a composited object — a raster
// image (`img`/`avatarImg`/`fileImg`) or a class overlay (`base` + optional
// `inside`/`overlay`). The exact set paintGlyph renders. Shared across the
// icon system (Filer tiles, desktop, taskbar buttons, tray icons, menus).
export function glyphFromName(value: string): GlyphIcon | null {
  return /^px-[a-z0-9-]+$/.test(value) ? (value as GlyphIcon) : null;
}

const glyphIcon = glyphFromName;

function glyphSpecFrom(value: unknown): GlyphSpec | null {
  if (typeof value === "string") return glyphIcon(value);
  if (typeof value !== "object" || value === null) return null;
  if ("img" in value && typeof value.img === "string") return { img: value.img };
  if ("avatarImg" in value && typeof value.avatarImg === "string") {
    return { avatarImg: value.avatarImg };
  }
  if ("fileImg" in value && typeof value.fileImg === "string") return { fileImg: value.fileImg };
  if (!("base" in value) || typeof value.base !== "string") return null;
  const base = glyphIcon(value.base);
  if (!base) return null;
  const inside =
    "inside" in value && typeof value.inside === "string" ? glyphIcon(value.inside) : null;
  const overlay =
    "overlay" in value && typeof value.overlay === "string" ? glyphIcon(value.overlay) : null;
  return {
    base,
    ...(inside ? { inside } : {}),
    ...(overlay ? { overlay } : {}),
  };
}

// The slice of a VFS entry the glyph resolvers read. `icon` is `unknown`
// because a raw VFS entry carries it loosely (a class string or a composited
// spec set by the record) — glyphForEntry narrows it to GlyphSpec on the way
// out.
interface GlyphEntry {
  type?: string;
  icon?: unknown;
  iconImg?: string;
  path?: string | null;
}

// ── Resolvers ─────────────────────────────────────────────────────────

// Cascade for a VFS entry:
//   1. entry.iconImg → { img } (shortcut-style raster logos)
//   2. entry.icon    → class string or composed spec set by the entry
//   3. registry's    → type → fileIcon mapping
//   4. generic default by type — a folder reads as the plain pixelarticons
//      folder glyph, every other (or unknown) type as the plain file glyph.
// A real entry ALWAYS resolves to a glyph; only a missing entry yields null.
export function glyphForEntry(entry: GlyphEntry | null | undefined): GlyphSpec | null {
  if (!entry) return null;
  if (entry.iconImg) return { img: entry.iconImg };
  return (
    glyphSpecFrom(entry.icon) ||
    glyphForType(iconForType(entry.type)) ||
    defaultGlyphForType(entry.type)
  );
}

// The generic glyph when nothing more specific is known. Folders read as a
// folder; everything else as a plain file. This is the single source of the
// "unknown thing" icon — there is no anonymous placeholder box anymore.
const GENERIC_GLYPH: GlyphIcon = "px-file";
function glyphForType(
  value: string | { base: string; overlay: string } | GlyphComposite | null | undefined,
): GlyphSpec | null {
  return glyphSpecFrom(value);
}
function defaultGlyphForType(type: string | undefined): GlyphIcon {
  return type === "folder" ? "px-folder" : GENERIC_GLYPH;
}

// Launcher glyph for a registry app id. Returns null for unknown ids
// or apps that don't declare an icon.
export function glyphForApp(appId: string): GlyphIcon | null {
  if (!appId) return null;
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

// ── Painter ───────────────────────────────────────────────────────────

// Build a glyph wrap div ready to mount. Single source of truth for
// the icon-container shape used across desktop / Filer / Info /
// Quick Look / Start menu — see the `.yore-glyph` rules in base.css.
//
// Opts:
//   className   surface-specific size class (yore-filer-glyph, …)
//   isAlias     true → corner ↗ badge (.yore-alias-glyph)
//   isShared    true → corner share badge (.yore-shared-glyph)
//   syncStatus  "syncing" | "syncing-up" | "syncing-down" → .yore-syncing-glyph
//               (beats isShared; alias still wins)
//
// A falsy glyph resolves to the generic file glyph, so every surface always
// renders a real icon — there is no anonymous placeholder box.
//
// Returns the wrap element.
export function createGlyph(
  glyph: GlyphSpec | null | undefined,
  opts: {
    className?: string;
    isAlias?: boolean;
    isShared?: boolean;
    syncStatus?: string | null;
  } = {},
) {
  const { className, isAlias, isShared, syncStatus } = opts;
  const el = document.createElement("div");
  el.className = className ? `yore-glyph ${className}` : "yore-glyph";
  const syncing = !!syncStatus && syncStatus !== "idle";
  if (isAlias) el.classList.add("yore-alias-glyph");
  else if (syncing) el.classList.add("yore-syncing-glyph");
  else if (isShared) el.classList.add("yore-shared-glyph");
  paintGlyph(el, glyph || GENERIC_GLYPH);
  return el;
}

/** Patch syncing / shared overlay classes on an existing glyph wrap. */
export function setGlyphSyncStatus(el: HTMLElement, syncStatus: string | null | undefined) {
  const syncing = !!syncStatus && syncStatus !== "idle";
  el.classList.toggle("yore-syncing-glyph", syncing && !el.classList.contains("yore-alias-glyph"));
  if (syncing) el.classList.remove("yore-shared-glyph");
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
export function upgradeGlyphWhenDetected(
  container: HTMLElement,
  entry: GlyphEntry | null | undefined,
) {
  upgradeGlyphSpecWhenDetected(entry, (spec) => {
    while (container.firstChild) container.removeChild(container.firstChild);
    paintGlyph(container, spec);
  });
}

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

// Run the detection chain against a concrete `file` entry and repaint the
// container in place when it lands. `isGeneric` is read from the entry's own
// sync glyph so a mime-family class glyph only replaces the plain px-file
// default — a raster extracted icon always wins.
function runDetectionUpgrade(entry: GlyphEntry, apply: (spec: GlyphSpec) => void) {
  const isGeneric = glyphForEntry(entry) === GENERIC_GLYPH;
  import("./type-detect.ts")
    .then(({ detectEntry }) => detectEntry(entry))
    .then((det) => {
      if (!det?.icon) return;
      const isRaster = typeof det.icon === "object" && det.icon.fileImg;
      if (!isRaster && !isGeneric) return; // class glyphs don't stomp curated icons
      if (typeof det.icon === "string") {
        const icon = glyphIcon(det.icon);
        if (icon) apply(icon);
      } else if (det.icon && typeof det.icon === "object") apply(det.icon);
    })
    .catch(() => {});
}

export function paintGlyph(container: HTMLElement, glyph: GlyphSpec | null | undefined) {
  if (!glyph) return false;
  if (typeof glyph === "string") {
    const g = document.createElement("span");
    g.className = "px-icon " + glyph;
    container.appendChild(g);
    return true;
  }
  if (glyph.img) {
    const im = document.createElement("img");
    im.className = "yore-blueprint-img";
    im.src = glyph.img;
    im.alt = "";
    container.appendChild(im);
    return true;
  }
  if (glyph.avatarImg) {
    const im = document.createElement("img");
    im.className = "yore-avatar-img";
    im.src = glyph.avatarImg;
    im.alt = "";
    container.appendChild(im);
    return true;
  }
  if (glyph.fileImg) {
    const im = document.createElement("img");
    im.className = "yore-file-icon-img";
    im.src = glyph.fileImg;
    im.alt = "";
    container.appendChild(im);
    return true;
  }
  if ("base" in glyph) {
    const b = document.createElement("span");
    b.className = "px-icon " + glyph.base;
    container.appendChild(b);
  }
  if (glyph.inside) {
    const i = document.createElement("span");
    i.className = "yore-glyph-inside px-icon " + glyph.inside;
    container.appendChild(i);
  }
  if (glyph.overlay) {
    const o = document.createElement("span");
    o.className = "yore-glyph-overlay px-icon " + glyph.overlay;
    container.appendChild(o);
  }
  return true;
}

// Shell glyphs (Start Menu, Quick Look) can render before the first toolkit
// app imports gui-app.ts. Register at the glyph system itself so their first
// retained paint never depends on an unrelated app having opened already.
setWidgetGlyphProvider((element, spec) => paintGlyph(element, spec));
