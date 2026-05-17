// Icon glyph resolution + painting. Single source of truth for "what
// icon does X look like" across the desktop, taskbar, Filer, Quick
// Launch, start menu, properties, and quick look.
//
// A glyph spec is either:
//   - string             → single px-icon class (e.g. 'px-folder')
//   - { base, overlay? } → base px-icon + optional corner overlay
//                          (the classic Mac "doc with creator badge" look)
//   - { img }            → raster <img> (e.g. /Work, /Projects logos).
//                          Gets the .cb-blueprint-img class so the
//                          shared filter in base.css tints it to match
//                          the chrome — renderers never apply that
//                          filter themselves.
//   - { avatarImg }      → raster <img> rendered as-is, no tint filter.
//                          For full-color portraits / identicons that
//                          need to keep their own colors (e.g. Buddies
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

import { APPS, iconForType } from './app-registry.js';
import { stat as vfsStat, resolveAlias } from './vfs/index.js';

// ── Resolvers ─────────────────────────────────────────────────────────

// Cascade for a VFS entry:
//   1. entry.iconImg → { img } (shortcut-style raster logos)
//   2. entry.icon    → class string or composed spec set by the entry
//   3. registry's    → type → fileIcon mapping
// Returns null when nothing applies — callers can chain their own
// last-resort fallback.
export function glyphForEntry(entry) {
  if (!entry) return null;
  if (entry.iconImg) return { img: entry.iconImg };
  return entry.icon || iconForType(entry.type) || null;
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
  if (entry.type === 'alias') {
    const target = await resolveAlias(path).catch(() => null);
    if (target) return glyphForEntry(target);
    return entry.icon || null;
  }
  return glyphForEntry(entry);
}

// ── Painter ───────────────────────────────────────────────────────────

export function paintGlyph(container, glyph) {
  if (!glyph) return false;
  if (typeof glyph === 'string') {
    const g = document.createElement('span');
    g.className = 'px-icon ' + glyph;
    container.appendChild(g);
    return true;
  }
  if (glyph.img) {
    const im = document.createElement('img');
    im.className = 'cb-blueprint-img';
    im.src = glyph.img;
    im.alt = '';
    container.appendChild(im);
    return true;
  }
  if (glyph.avatarImg) {
    const im = document.createElement('img');
    im.className = 'cb-avatar-img';
    im.src = glyph.avatarImg;
    im.alt = '';
    container.appendChild(im);
    return true;
  }
  if (glyph.base) {
    const b = document.createElement('span');
    b.className = 'px-icon ' + glyph.base;
    container.appendChild(b);
  }
  if (glyph.overlay) {
    const o = document.createElement('span');
    o.className = 'cb-glyph-overlay px-icon ' + glyph.overlay;
    container.appendChild(o);
  }
  return true;
}

