// Pure matchers for file-handler resolution. Leaf module — no DOM / IDB /
// registry imports — so it loads cleanly headless under `bun test`.
//
// Apps declare *secondary* file handlers on their manifest via
// `secondaryOpens: [...]` — apps that CAN open an entry but shouldn't be
// its default opener (which is driven by `opens` / `creator`). The
// file-opener surfaces them in the "Open With ▸" context-menu submenu.
//
// Each `secondaryOpens` matcher is one of:
//   "music"                       → type-code match (entry.type === "music")
//   { type: "file" }              → type-code match (object form)
//   { ext: "zip" }                → extension match on the entry's filename
//   { ext: ["zip", "rar", ".gz"] }→ any of several extensions (dot optional)
//   { type: "file", ext: "zip" }  → BOTH the type and an extension must match
//
// Extension matching reads the entry's `origName` (the imported filename,
// preserved through VFS writes) falling back to `name` / `label`.

// Minimal structural shapes this leaf module matches against — kept
// local (no registry/vfs imports) so it stays bun-test importable.
export type OpenerMatcher = string | { type?: string | null; ext?: string | string[] | null };

interface NamedEntry {
  type?: string;
  path?: string | null;
  origName?: string;
  label?: unknown; // VfsEntry carries label via its index signature
  name?: string;
}

// The lowercased filename an extension matcher tests against.
export function entryFilename(entry: NamedEntry) {
  return String(entry?.origName || entry?.name || entry?.label || "").toLowerCase();
}

function normExt(ext: string) {
  return String(ext).toLowerCase().replace(/^\.+/, "");
}

function extMatches(entry: NamedEntry, ext: string | string[]) {
  const exts = Array.isArray(ext) ? ext : [ext];
  const name = entryFilename(entry);
  return exts.some((e) => {
    const n = normExt(e);
    return n.length > 0 && name.endsWith("." + n);
  });
}

// Does a single `secondaryOpens` matcher apply to `entry`?
export function matchesOpener(matcher: OpenerMatcher, entry: NamedEntry) {
  if (!matcher || !entry) return false;
  if (typeof matcher === "string") return entry.type === matcher;
  if (typeof matcher === "object") {
    if (matcher.type != null && entry.type !== matcher.type) return false;
    if (matcher.ext != null) return extMatches(entry, matcher.ext);
    // Type-only object form ({ type: "file" }) — already passed the
    // type gate above; an object with neither field matches nothing.
    return matcher.type != null;
  }
  return false;
}

// Does any of an app's `secondaryOpens` matchers apply to `entry`?
export function appHandlesAsSecondary(
  app: { secondaryOpens?: OpenerMatcher[] } | null | undefined,
  entry: NamedEntry,
) {
  const list = app?.secondaryOpens;
  if (!Array.isArray(list)) return false;
  return list.some((m) => matchesOpener(m, entry));
}
