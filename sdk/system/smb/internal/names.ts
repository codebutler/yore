// SMB share names, Windows pathname normalization, Alternate Data Stream
// detection, and DOS/Windows wildcard matching ([MS-FSCC] §2.1.5, [MS-FSA] §2.1.4.4).

import { NTSTATUS } from "./types.ts";

/**
 * [MS-FSCC] Section 2.1.5 Pathname:
 *
 * "- A pathname MUST be no more than 32,760 characters in length.
 *  - A pathname is composed of one or more pathname components separated by the
 *    '\' backslash character.
 *  - Each pathname component has one of the following forms:
 *    - A dot directory name as specified in section 2.1.5.1.
 *    - A filename as specified in section 2.1.5.2, optionally followed by a ':'
 *      colon character and a streamname ... optionally followed by a ':' colon
 *      character and a streamtype."
 */
export const MAX_SMB_PATH_CHARS = 4096;

/**
 * [MS-FSCC] Section 2.1.5.2 Filename:
 * Characters forbidden in Windows filenames: 0x00–0x1F, < > : " / \ | ? *
 */
const ILLEGAL_CHAR_RE = /[<>:"/\\|?*]/;

function hasIllegalFilenameChar(s: string): boolean {
  if (ILLEGAL_CHAR_RE.test(s)) return true;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) < 0x20) return true;
  }
  return false;
}

function sanitizeShareLabel(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] ?? "";
    const code = raw.charCodeAt(i);
    out += code < 0x20 || ILLEGAL_CHAR_RE.test(ch) ? "_" : ch;
  }
  return out.trim().slice(0, 64) || "Share";
}

export type ParsedSmbPath =
  | { readonly ok: true; readonly segments: readonly string[]; readonly stream: string | null }
  | { readonly ok: false; readonly status: number; readonly reason: string };

/**
 * Normalize a wire SMB relative pathname into validated path segments.
 * Rejects path traversal (".."), control chars, illegal Windows characters,
 * leading "." segments (VFS hidden/sidecar convention), and flags non-default
 * NTFS Alternate Data Streams (e.g. "foo.txt:Zone.Identifier:$DATA") so callers
 * return STATUS_OBJECT_NAME_NOT_FOUND cleanly.
 */
export function parseSmbRelativePath(raw: string): ParsedSmbPath {
  if (raw.length > MAX_SMB_PATH_CHARS) {
    return { ok: false, status: NTSTATUS.OBJECT_NAME_INVALID, reason: "path too long" };
  }
  if (raw.includes("\0")) {
    return { ok: false, status: NTSTATUS.OBJECT_NAME_INVALID, reason: "NUL in path" };
  }
  // Strip optional leading and trailing backslashes ("" or "\" -> share root).
  let trimmed = raw;
  while (trimmed.startsWith("\\")) trimmed = trimmed.slice(1);
  while (trimmed.endsWith("\\")) trimmed = trimmed.slice(0, -1);
  if (trimmed === "" || trimmed === ".") {
    return { ok: true, segments: [], stream: null };
  }

  const rawParts = trimmed.split("\\");
  const segments: string[] = [];
  let stream: string | null = null;

  for (let i = 0; i < rawParts.length; i++) {
    let part = rawParts[i] ?? "";
    if (!part) {
      return { ok: false, status: NTSTATUS.OBJECT_NAME_INVALID, reason: "empty segment" };
    }
    if (part === ".") continue;
    // [MS-FSCC] §2.1.5.1: "Except where explicitly permitted, a pathname
    // component that is a dot directory name MUST NOT be sent over the wire."
    if (part === "..") {
      return { ok: false, status: NTSTATUS.OBJECT_NAME_INVALID, reason: "dot-dot not permitted" };
    }
    // Only the last component may carry an optional ":stream[:type]" suffix.
    if (i === rawParts.length - 1 && part.includes(":")) {
      const colon = part.indexOf(":");
      const base = part.slice(0, colon);
      const rest = part.slice(colon + 1);
      // Default anonymous data stream "::$DATA" refers to the file itself.
      if (rest.toUpperCase() === ":$DATA" || rest.toUpperCase() === "$DATA") {
        part = base;
      } else {
        part = base;
        stream = rest;
      }
      if (!part) {
        return { ok: false, status: NTSTATUS.OBJECT_NAME_NOT_FOUND, reason: "bare stream name" };
      }
    }
    if (part.includes("/") || hasIllegalFilenameChar(part)) {
      return {
        ok: false,
        status: NTSTATUS.OBJECT_NAME_INVALID,
        reason: `illegal filename ${JSON.stringify(part)}`,
      };
    }
    segments.push(part);
  }

  return { ok: true, segments, stream };
}

/**
 * Validate a newly created filename under Yore's sharing rules:
 * valid Windows filename, single plain segment, and must not start with '.'
 * (reserved for VFS sidecars/dotfiles).
 */
export function isValidGuestCreateName(name: string): boolean {
  if (!name || name === "." || name === "..") return false;
  if (name.startsWith(".")) return false;
  if (name.length > 255) return false;
  return !hasIllegalFilenameChar(name);
}

/** Case-insensitive comparison for SMB filenames (Windows semantics). */
export function sameSmbName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Produce collision-free SMB share names from Yore shared folder paths.
 * Keeps names <= 80 chars, strips illegal characters, numbers duplicates.
 */
export function shareNamesFor(labels: readonly string[]): string[] {
  const used = new Set<string>(["ipc$", "admin$"]);
  return labels.map((raw) => {
    const clean = sanitizeShareLabel(raw);
    if (!used.has(clean.toLowerCase())) {
      used.add(clean.toLowerCase());
      return clean;
    }
    for (let n = 2; ; n++) {
      const candidate = `${clean} ${String(n)}`;
      if (!used.has(candidate.toLowerCase())) {
        used.add(candidate.toLowerCase());
        return candidate;
      }
    }
  });
}

/**
 * Match a filename against an SMB/DOS wildcard search pattern ([MS-FSA] §2.1.4.4):
 * - `*` matches zero or more characters
 * - `?` matches any single character (or end-of-name for DOS compatibility)
 * - `<` (DOS_STAR): matches zero or more chars up to the last dot
 * - `>` (DOS_QM): matches one char except dot, or zero chars before dot/end
 * - `"` (DOS_DOT): matches a literal dot or end of name
 * Case-insensitive.
 */
export function matchSmbPattern(name: string, pattern: string): boolean {
  if (!pattern || pattern === "*" || pattern === "*.*" || pattern === '*"*') return true;
  const n = name.toLowerCase();
  const p = pattern.toLowerCase();
  // Translate Windows DOS wildcards into a simple bounded DP matcher (no RegExp ReDoS).
  const memo = new Map<number, boolean>();
  const match = (ni: number, pi: number): boolean => {
    const key = (ni << 16) | pi;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;

    let res = false;
    if (pi === p.length) {
      res = ni === n.length;
    } else {
      const pc = p[pi] ?? "";
      if (pc === "*") {
        res = match(ni, pi + 1) || (ni < n.length && match(ni + 1, pi));
      } else if (pc === "<") {
        // DOS_STAR: matches 0+ chars, stopping before the last '.' if followed by '"'
        res = match(ni, pi + 1) || (ni < n.length && match(ni + 1, pi));
      } else if (pc === "?") {
        res = ni < n.length && match(ni + 1, pi + 1);
      } else if (pc === ">") {
        // DOS_QM: matches 1 char (not '.') or 0 chars at end or before '.'
        if (ni === n.length || n[ni] === ".") {
          res = match(ni, pi + 1);
        } else {
          res = match(ni + 1, pi + 1);
        }
      } else if (pc === '"') {
        // DOS_DOT: matches '.' or end of string
        if (ni === n.length) res = match(ni, pi + 1);
        else if (n[ni] === ".") res = match(ni + 1, pi + 1);
      } else {
        res = ni < n.length && n[ni] === pc && match(ni + 1, pi + 1);
      }
    }
    memo.set(key, res);
    return res;
  };
  return match(0, 0);
}

/**
 * Parse a UNC share path like `\\SERVER\Share` into `{ server, share }`.
 */
export function parseUncSharePath(unc: string): {
  readonly server: string;
  readonly share: string;
} | null {
  const clean = unc.replace(/^\\+/, "");
  const slash = clean.indexOf("\\");
  if (slash <= 0) return null;
  const server = clean.slice(0, slash).trim();
  const rest = clean.slice(slash + 1);
  const nextSlash = rest.indexOf("\\");
  const share = (nextSlash >= 0 ? rest.slice(0, nextSlash) : rest).trim();
  if (!server || !share) return null;
  return { server, share };
}
