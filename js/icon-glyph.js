// Shared glyph painter. Renders an icon spec into a container.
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
//   - null / undefined   → caller's fallback runs instead
//
// Returns true if it stamped something, false if nothing to stamp.
//
// Used by the desktop icon renderer + Filer tile renderer + any future
// surface that shows VFS-entry glyphs.

import { iconForType } from './app-registry.js';

// Resolve the default glyph spec for a VFS entry. Precedence:
//   1. entry.iconImg → { img } (shortcut-style raster logos)
//   2. entry.icon    → class string or composed spec set by the entry
//   3. registry's    → type→fileIcon mapping
// Returns null when nothing applies — callers can chain their own
// last-resort fallback.
//
// Renderers with alias/trash/peer-specific overrides (desktop, Quick
// Launch) compute their own glyph first and use this only as a tail.
export function resolveEntryGlyph(entry) {
  if (!entry) return null;
  if (entry.iconImg) return { img: entry.iconImg };
  return entry.icon || iconForType(entry.type) || null;
}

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
