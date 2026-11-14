// VFS plugins — a format-blind registry for "foreign file format"
// support (docs/classic-mac-vfs-plugin-plan.md). The VFS core knows
// nothing about any specific format; plugins contribute through three
// generic capabilities:
//
//   claims(entry)            sync, cheap — does this plugin want to
//                            inspect this entry? Name/extension/stamped-
//                            field test only, no I/O. Lives HERE in the
//                            lightweight manifest so the metadata channel
//                            can gate without fetching plugin code.
//   inspect(entry, io)       async, heavy — read (slices of) the entry
//                            via the injected io and return generic
//                            metadata (mime/kind/description/icon/
//                            fields/openWith). Runs through
//                            type-detect.js's provider chain, which owns
//                            caching. Lives in the lazily-imported
//                            plugin module.
//   foldIngest(name, bytes)  async, heavy — offered each single file
//                            arriving at an ingest boundary (OS drop,
//                            archive extraction); may fold a container
//                            format into one record-with-xattrs
//                            ({ nameHint, record }) or return null to
//                            decline. Gated by the manifest's cheap
//                            foldClaims(name). One input file, one
//                            record out — there is deliberately no
//                            multi-file/sibling folding.
//
// This module is a pure leaf (no DOM, no IDB, no vfs import), so it loads
// cleanly under `bun test`. Plugin modules load only through the dynamic
// `module()` thunks.

/** @import { GlyphSpec } from "../../../platform/renderer/glyph-contract.ts" */
/** @import * as ClassicMac from "./plugins/classic-mac/index.ts" */

/**
 * @typedef {{
 *   mime?: string,
 *   description?: string,
 *   kind?: string|null,
 *   icon?: GlyphSpec|null,
 *   openWith?: string,
 *   section?: { title: string, fields: Record<string, string>, covers?: string[] },
 * }} Inspection
 *
 * @typedef {{
 *   id: string,
 *   claims: (entry: Parameters<typeof ClassicMac.inspect>[0]|null|undefined) => boolean,
 *   foldClaims?: (name: string) => boolean,
 *   module: () => Promise<PluginModule>,
 * }} VfsPluginManifest
 * @typedef {{inspect?:typeof ClassicMac.inspect,foldIngest?:typeof ClassicMac.foldIngest}} PluginModule
 */

// Case-insensitive extension test against the entry's imported filename
// (origName survives VFS writes; name is the fallback for read-only
// mounts). Shared by plugin manifests so each claims() stays a one-liner.
/** @param {Parameters<typeof ClassicMac.inspect>[0]|null|undefined} entry
 * @param {readonly string[]} exts */
export function entryHasExt(entry, exts) {
  const name = (entry?.origName || entry?.name || "").toLowerCase();
  return exts.some((e) => name.endsWith("." + e));
}

// ── Built-in plugin table ────────────────────────────────────────────
// Static like vfs/index.js's MOUNTS: plugins are system components, not
// runtime-registered extensions. The manifests here must stay feather-
// weight — matchers only, heavy code behind module().

/** @type {VfsPluginManifest[]} */
const PLUGINS = [
  {
    id: "mega-drive",
    claims: (entry) => entryHasExt(entry, ["md", "gen"]),
    module: () => import("./plugins/mega-drive.ts"),
  },
  {
    id: "classic-mac",
    // Folded records carry macType; raw suspects match by extension
    // (.bin MacBinary, .sit/.hqx archives, raw HFS disk images).
    claims: (entry) =>
      typeof entry?.macType === "string" ||
      entryHasExt(entry, ["bin", "sit", "hqx", "img", "dsk", "hfv"]),
    foldClaims: (name) => /\.bin$/i.test(name),
    module: () => import("./plugins/classic-mac/index.ts"),
  },
  {
    id: "pe-icons",
    // Windows executables + standalone icons — pure-inspect (real
    // embedded icons + header fields); routing stays with Wine's
    // manifest openExts.
    claims: (entry) => entryHasExt(entry, ["exe", "dll", "scr", "ico"]),
    module: () => import("./plugins/pe-icons/index.ts"),
  },
];

/** @type {Map<string,Promise<PluginModule>>} */
const loaded = new Map(); // id → Promise<module>

/** @param {VfsPluginManifest} p */
export function loadPlugin(p) {
  let hit = loaded.get(p.id);
  if (!hit) {
    hit = p.module();
    loaded.set(p.id, hit);
    void hit.catch(() => loaded.delete(p.id));
  }
  return hit;
}

/** Manifests whose claims() passes for this entry, in table order. */
/** @param {Parameters<typeof ClassicMac.inspect>[0]|null|undefined} entry */
export function pluginsClaiming(entry) {
  return PLUGINS.filter((p) => {
    try {
      return p.claims(entry);
    } catch {
      return false;
    }
  });
}

/** Manifests whose foldClaims() passes for this incoming filename. */
/** @param {string} name */
export function pluginsFoldClaiming(name) {
  return PLUGINS.filter((p) => {
    try {
      return !!p.foldClaims?.(name);
    } catch {
      return false;
    }
  });
}
