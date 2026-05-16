// Shared glyph painter. Renders an icon spec into a container.
//
// A glyph spec is either:
//   - string             → single px-icon class (e.g. 'px-folder')
//   - { base, overlay? } → base px-icon + optional corner overlay
//                          (the classic Mac "doc with creator badge" look)
//   - null / undefined   → caller's fallback runs instead
//
// Returns true if it stamped something, false if nothing to stamp.
//
// Used by the desktop icon renderer + Filer tile renderer + any future
// surface that shows VFS-entry glyphs.

export function paintGlyph(container, glyph) {
  if (!glyph) return false;
  if (typeof glyph === 'string') {
    const g = document.createElement('span');
    g.className = 'px-icon ' + glyph;
    container.appendChild(g);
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
