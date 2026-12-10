// Pure `.syncignore` pattern parser & matcher for folder-sync.
// Supports gitignore-style rules: comments (#), blank lines, negation (!),
// directory-only patterns (trailing /), root-anchored patterns (leading or
// interior /), unanchored basename globs, `*`, `?`, `**`, and `[abc]` classes.
// Leaf-safe (no VFS / DOM / network).

import { sanitizeRelPath } from "./paths.ts";

export const SYNC_IGNORE_FILE = ".syncignore";

interface CompiledRule {
  readonly raw: string;
  readonly negated: boolean;
  readonly dirOnly: boolean;
  readonly anchored: boolean;
  readonly regex: RegExp;
}

export interface SyncIgnoreMatcher {
  /** Number of active (non-comment, non-empty) rules. */
  readonly ruleCount: number;
  /** True when `relPath` (or any of its ancestor directories) is ignored. */
  isIgnored(relPath: string, isDir?: boolean): boolean;
}

function escapeRegexChar(ch: string): string {
  return /[.+^${}()|\\]/.test(ch) ? `\\${ch}` : ch;
}

/** Compile a single glob pattern (posix `/` separated) into a full-match RegExp. */
function globToRegex(pattern: string): RegExp {
  let out = "^";
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern.charAt(i);
    if (ch === "\\" && i + 1 < pattern.length) {
      out += escapeRegexChar(pattern.charAt(i + 1));
      i += 2;
      continue;
    }
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        // Consume any extra consecutive stars as `**`.
        let end = i + 2;
        while (pattern[end] === "*") end++;
        const prevSlash = i === 0 || pattern[i - 1] === "/";
        const nextSlash = pattern[end] === "/";
        if (prevSlash && nextSlash) {
          // `**/foo` or `a/**/b` matches zero or more directories.
          out += "(?:.*/)?";
          i = end + 1;
          continue;
        }
        if (prevSlash && end === pattern.length) {
          // `foo/**` or `**` matches everything remaining.
          out += ".*";
          i = end;
          continue;
        }
        out += ".*";
        i = end;
        continue;
      }
      out += "[^/]*";
      i++;
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      i++;
      continue;
    }
    if (ch === "[") {
      // Character class `[abc]` or `[!0-9]`.
      let j = i + 1;
      if (j < pattern.length && (pattern[j] === "!" || pattern[j] === "^")) j++;
      if (j < pattern.length && pattern[j] === "]") j++;
      while (j < pattern.length && pattern[j] !== "]") j++;
      if (j < pattern.length && pattern[j] === "]") {
        let body = pattern.slice(i + 1, j);
        if (body.startsWith("!")) body = "^" + body.slice(1);
        out += `[${body}]`;
        i = j + 1;
        continue;
      }
      out += "\\[";
      i++;
      continue;
    }
    out += escapeRegexChar(ch);
    i++;
  }
  out += "$";
  return new RegExp(out);
}

/** Strip trailing unescaped spaces/tabs (preserving `\ `). */
function stripTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) {
    let slashes = 0;
    for (let k = end - 2; k >= 0 && line[k] === "\\"; k--) slashes++;
    if (slashes % 2 === 1) break;
    end--;
  }
  return line.slice(0, end);
}

function parseRule(rawLine: string): CompiledRule | null {
  const trimmed = stripTrailingSpaces(rawLine.replace(/\r$/, ""));
  if (!trimmed) return null;
  if (trimmed.startsWith("#")) return null;

  let pattern = trimmed;
  let negated = false;
  if (pattern.startsWith("!")) {
    negated = true;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith("\\#") || pattern.startsWith("\\!")) {
    pattern = pattern.slice(1);
  }
  if (!pattern) return null;

  let dirOnly = false;
  if (pattern.endsWith("/") && !pattern.endsWith("\\/")) {
    dirOnly = true;
    pattern = pattern.replace(/\/+$/, "");
  }
  if (!pattern) return null;

  let anchored = false;
  if (pattern.startsWith("/")) {
    anchored = true;
    pattern = pattern.replace(/^\/+/, "");
  } else if (pattern.includes("/")) {
    anchored = true;
  }
  if (!pattern) return null;

  return {
    raw: trimmed,
    negated,
    dirOnly,
    anchored,
    regex: globToRegex(pattern),
  };
}

function evaluateSinglePath(rules: readonly CompiledRule[], rel: string, isDir: boolean): boolean {
  const slash = rel.lastIndexOf("/");
  const base = slash >= 0 ? rel.slice(slash + 1) : rel;
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDir) continue;
    const target = rule.anchored ? rel : base;
    if (rule.regex.test(target)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

export const EMPTY_SYNC_IGNORE: SyncIgnoreMatcher = {
  ruleCount: 0,
  isIgnored: () => false,
};

/**
 * Compile a `.syncignore` file's text into a reusable matcher.
 * Evaluates ancestor directories top-down: once a parent directory is ignored,
 * its descendants are always ignored (matching `.gitignore` semantics).
 */
export function compileSyncIgnore(text: string): SyncIgnoreMatcher {
  if (!text) return EMPTY_SYNC_IGNORE;
  const rules: CompiledRule[] = [];
  for (const line of text.split("\n")) {
    const parsed = parseRule(line);
    if (parsed) rules.push(parsed);
  }
  if (!rules.length) return EMPTY_SYNC_IGNORE;

  return {
    ruleCount: rules.length,
    isIgnored(relPath: string, isDir = false): boolean {
      const normalized = sanitizeRelPath(relPath);
      if (!normalized) return false;
      const parts = normalized.split("/");
      // Check each ancestor directory first. If an ancestor directory is ignored,
      // nothing inside it can be re-included by a negation rule.
      let prefix = "";
      for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (!part) continue;
        prefix = prefix ? `${prefix}/${part}` : part;
        if (evaluateSinglePath(rules, prefix, true)) return true;
      }
      return evaluateSinglePath(rules, normalized, isDir);
    },
  };
}
