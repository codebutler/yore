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
//                          Gets the .cb-blueprint-img class so the
//                          shared filter in base.css tints it to match
//                          the chrome — renderers never apply that
//                          filter themselves.
//   - { avatarImg }      → raster <img> rendered as-is, no tint filter.
//                          For full-color portraits / identicons that
//                          need to keep their own colors (e.g. Pager
//                          IM-window icons).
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

import { APPS, iconForType } from "./app-registry.js";
import { stat as vfsStat, resolveAlias } from "./vfs/index.js";

// ── Resolvers ─────────────────────────────────────────────────────────

// Cascade for a VFS entry:
//   1. entry.iconImg → { img } (shortcut-style raster logos)
//   2. entry.icon    → class string or composed spec set by the entry
//   3. registry's    → type → fileIcon mapping
//   4. generic default by type — a folder falls back to the plain
//      pixelarticons folder glyph, everything else to the plain file
//      glyph. Only `null` entries return null now, so renderers'
//      mini-window `fallbackClass` is a true last resort (an entry with
//      no type at all), not what a generic `type:'file'` record shows.
export function glyphForEntry(entry) {
  if (!entry) return null;
  if (entry.iconImg) return { img: entry.iconImg };
  return entry.icon || iconForType(entry.type) || defaultGlyphForType(entry.type);
}

// The last-resort generic glyph when nothing more specific is known.
// Folders read as a folder; any other (or unknown) type reads as a
// plain file rather than the anonymous mini-window placeholder.
function defaultGlyphForType(type) {
  return type === "folder" ? "px-folder" : "px-file";
}

// Launcher glyph for a registry app id. Returns null for unknown ids
// or apps that don't declare an icon.
export function glyphForApp(appId) {
  if (!appId) return null;
  return APPS[appId]?.icon || null;
}

// Async glyph for a VFS path. Stats the path, follows alias chains,
// then returns the resolved entry's glyph. Falls back to the alias
// entry's own icon if the chain is broken. Returns null when the path
// doesn't resolve at all.
export async function glyphForPath(path) {
  const entry = await vfsStat(path).catch(() => null);
  if (!entry) return null;
  if (entry.type === "alias") {
    const target = await resolveAlias(path).catch(() => null);
    if (target) return glyphForEntry(target);
    return entry.icon || null;
  }
  return glyphForEntry(entry);
}

// ── Painter ───────────────────────────────────────────────────────────

// Build a glyph wrap div ready to mount. Single source of truth for
// the icon-container shape used across desktop / Filer / Info /
// Quick Look / Start menu — see the `.cb-glyph` rules in base.css.
//
// Opts:
//   className     surface-specific size class (cb-filer-glyph, …)
//   isAlias       true → corner ↗ badge (.cb-alias-glyph)
//   isShared      true → corner share badge (.cb-shared-glyph)
//   fallbackClass class for the placeholder div when paintGlyph
//                 finds nothing to paint. Omit to leave the wrap empty.
//
// Returns the wrap element.
export function createGlyph(glyph, opts = {}) {
  const { className, isAlias, isShared, fallbackClass } = opts;
  const el = document.createElement("div");
  el.className = className ? `cb-glyph ${className}` : "cb-glyph";
  if (isAlias) el.classList.add("cb-alias-glyph");
  else if (isShared) el.classList.add("cb-shared-glyph");
  if (!paintGlyph(el, glyph) && fallbackClass) {
    const mini = document.createElement("div");
    mini.className = fallbackClass;
    el.appendChild(mini);
  }
  return el;
}

export function paintGlyph(container, glyph) {
  if (!glyph) return false;
  if (typeof glyph === "string") {
    const g = document.createElement("span");
    g.className = "px-icon " + glyph;
    container.appendChild(g);
    return true;
  }
  if (glyph.img) {
    const im = document.createElement("img");
    im.className = "cb-blueprint-img";
    im.src = glyph.img;
    im.alt = "";
    container.appendChild(im);
    return true;
  }
  if (glyph.avatarImg) {
    const im = document.createElement("img");
    im.className = "cb-avatar-img";
    im.src = glyph.avatarImg;
    im.alt = "";
    container.appendChild(im);
    return true;
  }
  if (glyph.base) {
    const b = document.createElement("span");
    b.className = "px-icon " + glyph.base;
    container.appendChild(b);
  }
  if (glyph.inside) {
    const i = document.createElement("span");
    i.className = "cb-glyph-inside px-icon " + glyph.inside;
    container.appendChild(i);
  }
  if (glyph.overlay) {
    const o = document.createElement("span");
    o.className = "cb-glyph-overlay px-icon " + glyph.overlay;
    container.appendChild(o);
  }
  return true;
}
