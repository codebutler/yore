// Pure, browser-free helpers for the document-window service (pc-os/documents).
// Path math + draft-name allocation + recents-list manipulation — NO vfs / DOM /
// localStorage imports, so this unit-tests under `bun test`. Everything that
// touches the VFS or dialogs lives in documents.ts (the host facade); this is its
// headless-testable core, mirroring the v1 logic in js/document-window.js.
//
// Drafts live under /Home/Library/<AppLabel>/Drafts/; promoted documents under
// /Home/Documents/<AppLabel>/. "AppLabel" is the human-cased dir segment
// ('Text', 'Page', 'Sheet', 'Paint') — stable identity, not the lowercase id.

export const LIBRARY_ROOT = "/Home/Library";
export const DOCUMENTS_ROOT = "/Home/Documents";
// Recents are kept per-app in localStorage, newest-first, capped at this many.
export const RECENTS_LIMIT = 10;

export function basename(p: string): string {
  if (!p) return "";
  return p.slice(p.lastIndexOf("/") + 1);
}

export function dirname(p: string): string {
  if (!p) return "";
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

export function draftsDir(appLabel: string): string {
  return `${LIBRARY_ROOT}/${appLabel}/Drafts`;
}

export function documentsDir(appLabel: string): string {
  return `${DOCUMENTS_ROOT}/${appLabel}`;
}

// True when `path` lives inside the drafts dir for `appLabel`. A file moved OUT
// of the drafts folder (promoted into /Home/Documents) is no longer a draft, so
// its close goes through the default hide flow instead of the delete prompt.
export function isDraftPath(appLabel: string, path: string | null | undefined): boolean {
  if (!path || !appLabel) return false;
  return path.startsWith(`${draftsDir(appLabel)}/`);
}

// Next unused "Draft" / "Draft 2" / "Draft 3" name given the set of names already
// in the drafts dir. Picks the smallest N≥1 such that "Draft" (N=1) or "Draft N"
// (N≥2) is free — so a deleted "Draft 3" (with 2 and 4 still present) is reclaimed
// rather than skipped. Pure: the caller passes the directory listing's names.
export function nextDraftName(existingNames: Iterable<string>): string {
  const used = new Set(existingNames);
  if (!used.has("Draft")) return "Draft";
  for (let n = 2; n < 10000; n++) {
    const candidate = `Draft ${n}`;
    if (!used.has(candidate)) return candidate;
  }
  // Cosmically unreachable (10k open drafts) — fall back to a unique-ish name.
  return `Draft ${used.size + 1}`;
}

// localStorage key for an app's recents list.
export function recentsKey(appLabel: string): string {
  return `cb.document.recents:${appLabel}`;
}

// Add `path` to the front of a recents list: drop any existing occurrence
// (dedupe), unshift, and cap at RECENTS_LIMIT. Returns a NEW array (pure). A
// caller filters out draft paths before calling — recents are saved documents.
export function addRecent(list: readonly string[], path: string, limit = RECENTS_LIMIT): string[] {
  const next = list.filter((p) => p !== path);
  next.unshift(path);
  if (next.length > limit) next.length = limit;
  return next;
}

// Sanitize a user-typed save/rename basename: trimmed, non-empty, no "/". Returns
// the clean name, or null when it isn't usable (the caller surfaces the error).
export function cleanDocumentName(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed.includes("/")) return null;
  return trimmed;
}
