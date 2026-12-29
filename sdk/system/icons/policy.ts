import type { FileIcon } from "../files.ts";
import type {
  GlyphComposite,
  GlyphIcon,
  GlyphSpec,
} from "../../platform/renderer/glyph-contract.ts";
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
  // A file's icon with nothing inside ({ base } — how the VFS hands every
  // icon out) is just that glyph.
  if (!inside && !overlay) return base;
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
export interface GlyphEntry {
  /** The app an `app` entry opens. */
  appId?: string;
  type?: string;
  icon?: unknown;
  iconImg?: string;
  path?: string | null;
}

// ── Resolvers ─────────────────────────────────────────────────────────

/** A glyph spec as a file's own icon: its class glyph and the glyph inside
 *  it. A raster (an image thumbnail) or an overlay has no file-icon form;
 *  null then, and the entry falls back to its type's glyph. */
export function fileIconForGlyph(spec: GlyphSpec | null): FileIcon | null {
  if (!spec) return null;
  if (typeof spec === "string") return { base: spec };
  if (!spec.base) return null;
  return spec.inside ? { base: spec.base, inside: spec.inside } : { base: spec.base };
}

// Cascade for a VFS entry:
//   1. entry.iconImg → { img } (shortcut-style raster logos)
//   2. entry.icon    → class string or composed spec set by the entry
//   3. registry's    → type → fileIcon mapping
//   4. generic default by type — a folder reads as the plain pixelarticons
//      folder glyph, every other (or unknown) type as the plain file glyph.
// A real entry ALWAYS resolves to a glyph; only a missing entry yields null.
export function resolveEntryGlyph(
  entry: GlyphEntry | null | undefined,
  typeIcon: Parameters<typeof glyphForType>[0],
): GlyphSpec | null {
  if (!entry) return null;
  if (entry.iconImg) return { img: entry.iconImg };
  return glyphSpecFrom(entry.icon) || glyphForType(typeIcon) || defaultGlyphForType(entry.type);
}

// The generic glyph when nothing more specific is known. Folders read as a
// folder; everything else as a plain file. This is the single source of the
// "unknown thing" icon — there is no anonymous placeholder box anymore.
export const GENERIC_GLYPH: GlyphIcon = "px-file";
function glyphForType(
  value: string | { base: string; overlay: string } | GlyphComposite | null | undefined,
): GlyphSpec | null {
  return glyphSpecFrom(value);
}
function defaultGlyphForType(type: string | undefined): GlyphIcon {
  return type === "folder" ? "px-folder" : GENERIC_GLYPH;
}
