// Path helpers for folder-sync. Leaf-safe (no VFS / DOM).

/** Relative path inside a share root: no leading slash, no "..", no NUL. */
export function sanitizeRelPath(raw: string): string | null {
  if (typeof raw !== "string" || !raw) return null;
  if (raw.includes("\0")) return null;
  const parts = raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((p) => p && p !== ".");
  if (!parts.length) return null;
  if (parts.some((p) => p === "..")) return null;
  return parts.join("/");
}

export function joinRoot(localRoot: string, rel: string): string {
  const root = localRoot.replace(/\/+$/, "");
  const r = sanitizeRelPath(rel);
  if (!r) throw new Error("invalid relative path");
  return `${root}/${r}`;
}

export function relFromRoot(localRoot: string, absPath: string): string | null {
  const root = localRoot.replace(/\/+$/, "");
  if (absPath === root) return "";
  const prefix = root + "/";
  if (!absPath.startsWith(prefix)) return null;
  return sanitizeRelPath(absPath.slice(prefix.length));
}

export function isUnderRoot(localRoot: string, absPath: string): boolean {
  const root = localRoot.replace(/\/+$/, "");
  return absPath === root || absPath.startsWith(root + "/");
}

export function conflictName(basename: string, hostname: string, when = new Date()): string {
  const stamp = when.toISOString().slice(0, 10);
  const safeHost = (hostname || "peer").replace(/[\\/:*?"<>|]/g, "_").slice(0, 32);
  const dot = basename.lastIndexOf(".");
  if (dot > 0) {
    const stem = basename.slice(0, dot);
    const ext = basename.slice(dot);
    return `${stem} (conflicted copy from ${safeHost} ${stamp})${ext}`;
  }
  return `${basename} (conflicted copy from ${safeHost} ${stamp})`;
}

export function basename(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}
