// Native glyph realization for the renderer-owned Glyph widget.

import { cachedDataUrlFromPixels } from "../../canvas.ts";
import type { GlyphSpec } from "../types.ts";

export function paintGlyph(container: HTMLElement, glyph: GlyphSpec | null | undefined): void {
  if (!glyph) return;
  if (typeof glyph === "string") {
    const icon = document.createElement("span");
    icon.className = `px-icon ${glyph}`;
    container.appendChild(icon);
    return;
  }
  const image =
    glyph.img ||
    glyph.avatarImg ||
    glyph.fileImg ||
    (glyph.pixels ? cachedDataUrlFromPixels(glyph.pixels) : "");
  if (image) {
    const element = document.createElement("img");
    element.className = glyph.img
      ? "yore-blueprint-img"
      : glyph.avatarImg || glyph.pixels
        ? "yore-avatar-img"
        : "yore-file-icon-img";
    element.src = image;
    element.alt = "";
    container.appendChild(element);
    return;
  }
  if (glyph.base) {
    const base = document.createElement("span");
    base.className = `px-icon ${glyph.base}`;
    container.appendChild(base);
  }
  if (glyph.inside) {
    const inside = document.createElement("span");
    inside.className = `yore-glyph-inside px-icon ${glyph.inside}`;
    container.appendChild(inside);
  }
  if (glyph.overlay) {
    const overlay = document.createElement("span");
    overlay.className = `yore-glyph-overlay px-icon ${glyph.overlay}`;
    container.appendChild(overlay);
  }
}
