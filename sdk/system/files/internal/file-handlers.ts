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
//   { ext: "ics", under: "/Neighbors" } → extension within a path prefix
//
// Extension matching reads the entry's `origName` (the imported filename,
// preserved through VFS writes) falling back to `name` / `label`.

// Minimal structural shapes this leaf module matches against — kept
// local (no registry/vfs imports) so it stays bun-test importable.
export type OpenerMatcher =
  | string
  | { type?: string | null; ext?: string | string[] | null; under?: string | string[] | null };

interface NamedEntry {
  type?: string;
  path?: string | null;
  origName?: string;
  label?: unknown; // FileEntry carries label via its index signature
  name?: string;
}

// The lowercased filename an extension matcher tests against.
export function entryFilename(entry: NamedEntry | null | undefined) {
  // Labels are an extensible VFS value; preserve the existing String coercion, including custom toString.
  // oxlint-disable-next-line typescript/no-base-to-string
  return String(entry?.origName || entry?.name || entry?.label || "").toLowerCase();
}

function normExt(ext: string) {
  return ext.toLowerCase().replace(/^\.+/, "");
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
export function matchesOpener(
  matcher: OpenerMatcher | null | undefined,
  entry: NamedEntry | null | undefined,
) {
  if (!matcher || !entry) return false;
  if (typeof matcher === "string") return entry.type === matcher;
  if (typeof matcher === "object") {
    if (matcher.type != null && entry.type !== matcher.type) return false;
    if (matcher.under != null) {
      const prefixes = Array.isArray(matcher.under) ? matcher.under : [matcher.under];
      if (
        !prefixes.some(
          (prefix) => prefix && (entry.path === prefix || entry.path?.startsWith(prefix + "/")),
        )
      )
        return false;
    }
    if (matcher.ext != null) return extMatches(entry, matcher.ext);
    // Type-only object form ({ type: "file" }) — already passed the
    // type gate above; an object with neither field matches nothing.
    return matcher.type != null || matcher.under != null;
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

// ── File-action contributions ─────────────────────────────────────────
// An app contributes context-menu verbs for matching files via its
// manifest `fileActions: [...]` field — pure data, so the shell's icon
// menu can offer the action (e.g. Archiver's "Extract") without ever
// loading the app's code. The owning app's module is loaded lazily only
// when the user clicks, via its runFileAction(id, ctx) hook (see
// sdk/system/files/internal/file-actions.ts). This is the manifest-declared sibling of
// `secondaryOpens` (which drives the "Open With ▸" submenu); the shared
// matcher grammar (type / ext) is identical.
export interface FileActionSpec {
  // Stable id passed to the app's runFileAction(id, ctx) hook.
  id: string;
  // Context-menu label ("Extract").
  label: string;
  // Optional pixelarticon glyph class for the menu row.
  icon?: string;
  // One matcher, or several (any match wins) — same grammar as
  // `secondaryOpens` entries.
  match: OpenerMatcher | OpenerMatcher[];
}

// The `fileActions` an app contributes that apply to `entry`, in
// declaration order. Empty when the app declares none or none match.
export function appFileActions(
  app: { fileActions?: FileActionSpec[] } | null | undefined,
  entry: NamedEntry,
): FileActionSpec[] {
  const list = app?.fileActions;
  if (!Array.isArray(list)) return [];
  return list.filter((spec) => {
    const matchers = Array.isArray(spec.match) ? spec.match : [spec.match];
    return matchers.some((m) => matchesOpener(m, entry));
  });
}
