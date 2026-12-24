// Path helpers for folder-sync. Leaf-safe (no VFS / DOM).

import { REAL_WRITE_TEMP_PREFIX } from "../../../platform/real-files.ts";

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

/** The form in which two spellings of one name are equal: a Mac's disk takes
 *  "Photos" and "photos", or the two ways to write an é, for one file. */
export function plainPath(path: string): string {
  return path.normalize("NFC").toLowerCase();
}

/** Whether `path` is the folder `root` or lies in it, however each is spelled. */
export function liesIn(root: string, path: string): boolean {
  return isUnderRoot(plainPath(root), plainPath(path).replace(/\/+$/, ""));
}

/** Whether two folders are one, or one lies in the other. */
export function foldersMeet(a: string, b: string): boolean {
  return liesIn(a, b) || liesIn(b, a);
}

/** What the version of `basename` made on `hostname` is called beside the one
 *  that has the name: "Letter (from Laptop).txt", and with the `n`th of them
 *  "Letter (from Laptop 2).txt". */
export function conflictName(basename: string, hostname: string, n = 1): string {
  const host = (hostname || "peer").replace(/[\\/:*?"<>|\p{Cc}]/gu, "_").slice(0, 32);
  const from = n === 1 ? host : `${host} ${String(n)}`;
  const dot = basename.lastIndexOf(".");
  return dot > 0
    ? `${basename.slice(0, dot)} (from ${from})${basename.slice(dot)}`
    : `${basename} (from ${from})`;
}

/** Whether a file is one Yore is just writing (`REAL_WRITE_TEMP_PREFIX`), or
 *  left behind when it was stopped in the middle. What may be the user's of
 *  these gets another name when a share starts (`leftExchanged`). */
export function isOwnName(rel: string): boolean {
  return basename(rel).startsWith(REAL_WRITE_TEMP_PREFIX);
}

export function basename(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}
