import { valueText } from "../../std/value-text.ts";
// Pure blog-post helpers — frontmatter parsing, date normalization, catalog
// shaping. The feed builder (`scripts/build-blog-feed.mjs`) walks posts at
// build time; Beacon's Atom `<content src>` fetch uses `parseFrontmatter`
// at read time so YAML fences never paint in the article. Headless-importable
// (no fetch/DOM).

export interface BlogPostMeta {
  /** Filename without `.md`, e.g. `2026-07-31-win2k-login-layout`. */
  slug: string;
  /** Repo-relative path, e.g. `blog/2026-07-31-win2k-login-layout.md`. */
  path: string;
  title: string;
  /**
   * Publication instant as UTC ISO-8601 (`YYYY-MM-DDTHH:mm:ssZ`).
   * Date-only frontmatter is normalized to midnight UTC so same-day posts
   * can still be ordered once they carry a time.
   */
  date: string;
  author?: string;
  session?: string;
  pr?: string;
  tags: string[];
  summary: string;
}

export interface ParsedMarkdown {
  meta: Record<string, unknown>;
  body: string;
}

const POST_FILE_RE = /^(\d{4}-\d{2}-\d{2})-.+\.md$/;
const DATE_ONLY_RE = /^(\d{4}-\d{2}-\d{2})$/;
const ISO_INSTANT_RE =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/;

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

function requiredCapture(match: RegExpExecArray, index: number, label: string): string {
  const capture = match[index];
  if (capture === undefined) throw new Error(`Missing ${label} capture`);
  return capture;
}

/** True for a committed post file (dated slug); skips README and assets. */
export function isBlogPostFilename(name: string): boolean {
  return POST_FILE_RE.test(name);
}

/**
 * Canonicalize a frontmatter / slug date to UTC `YYYY-MM-DDTHH:mm:ssZ`.
 * Accepts date-only (`2026-07-31` → midnight UTC) and ISO-8601 with optional
 * offset. Invalid / empty input yields `""`.
 */
export function normalizeBlogDate(raw: unknown): string {
  const s = valueText(raw ?? "").trim();
  if (!s) return "";
  const dateOnly = DATE_ONLY_RE.exec(s);
  if (dateOnly) return `${String(dateOnly[1])}T00:00:00Z`;
  const m = ISO_INSTANT_RE.exec(s);
  if (!m) {
    const ms = Date.parse(s);
    if (!Number.isFinite(ms)) return "";
    return toUtcIsoSeconds(new Date(ms));
  }
  const day = requiredCapture(m, 1, "date");
  const hh = requiredCapture(m, 2, "hour");
  const mm = requiredCapture(m, 3, "minute");
  const ss = m[4] ?? "00";
  const tz = m[5] || "Z";
  if (tz === "Z") return `${day}T${hh}:${mm}:${ss}Z`;
  const ms = Date.parse(
    `${day}T${hh}:${mm}:${ss}${tz.length === 5 ? `${tz.slice(0, 3)}:${tz.slice(3)}` : tz}`,
  );
  if (!Number.isFinite(ms)) return "";
  return toUtcIsoSeconds(new Date(ms));
}

function toUtcIsoSeconds(d: Date): string {
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${String(y)}-${mo}-${day}T${hh}:${mm}:${ss}Z`;
}

/**
 * Calendar day for list rows / human meta (`YYYY-MM-DD`).
 * Prefers the slug's dated prefix when present so a post labeled
 * `2026-07-28-…` still shows that day even if the stored instant
 * (git add time) crossed UTC midnight.
 */
export function formatBlogDate(iso: unknown, slug?: string): string {
  if (slug) {
    const fromSlug = /^(\d{4}-\d{2}-\d{2})/.exec(slug);
    if (fromSlug) return requiredCapture(fromSlug, 1, "slug date");
  }
  const n = normalizeBlogDate(iso);
  // Preserve the original printable fallback for a non-date metadata value.
  // oxlint-disable-next-line typescript/no-base-to-string
  return n ? n.slice(0, 10) : String(iso ?? "").slice(0, 10);
}

/**
 * Sort newest-first: slug calendar day, then full instant, then slug.
 * Day-first keeps a post labeled `2026-07-28-…` with that day's cluster even
 * when its stored UTC instant (git add time) crossed midnight — within a day,
 * the timestamp is what fixes same-day slug-alphabetical chaos.
 */
export function comparePostsNewestFirst(a: BlogPostMeta, b: BlogPostMeta): number {
  const dayA = formatBlogDate(a.date, a.slug);
  const dayB = formatBlogDate(b.date, b.slug);
  if (dayA !== dayB) return dayA < dayB ? 1 : -1;
  const ta = Date.parse(a.date) || 0;
  const tb = Date.parse(b.date) || 0;
  if (ta !== tb) return tb - ta;
  return a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0;
}

/**
 * Split a markdown document into YAML frontmatter + body. Missing or
 * malformed fences yield an empty meta object and the original text as body.
 */
export function parseFrontmatter(source: unknown): ParsedMarkdown {
  const text = valueText(source ?? "").replace(/^\uFEFF/, "");
  if (!text.startsWith("---\n") && !text.startsWith("---\r\n")) {
    return { meta: {}, body: text };
  }
  const end = text.indexOf("\n---", 3);
  if (end < 0) return { meta: {}, body: text };
  const fence = text.slice(end + 1, end + 4); // "---"
  if (fence !== "---") return { meta: {}, body: text };
  const raw = text.slice(4, end).replace(/\r\n/g, "\n");
  // Body starts after the closing `---` line (and its trailing newline).
  let bodyStart = end + 4; // at "---"
  if (text[bodyStart] === "\r") bodyStart++;
  if (text[bodyStart] === "\n") bodyStart++;
  return { meta: parseSimpleYaml(raw), body: text.slice(bodyStart) };
}

/** Tiny YAML subset used by `blog/*.md` frontmatter — no nested maps. */
export function parseSimpleYaml(raw: string): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = requiredAt(lines, i, "YAML line");
    i++;
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = requiredCapture(m, 1, "YAML key");
    const rest = requiredCapture(m, 2, "YAML value");
    if (rest === ">" || rest === "|") {
      const folded = rest === ">";
      const block: string[] = [];
      while (i < lines.length) {
        const next = requiredAt(lines, i, "YAML block line");
        if (next === "" || /^\s/.test(next)) {
          block.push(next.replace(/^\s*/, ""));
          i++;
          continue;
        }
        break;
      }
      const joined = folded
        ? block.join(" ").replace(/\s+/g, " ").trim()
        : block.join("\n").replace(/\n+$/, "");
      meta[key] = joined;
      continue;
    }
    if (rest === "" || rest === "[]") {
      // Possibly a block list on following lines.
      const items: string[] = [];
      while (i < lines.length) {
        const next = requiredAt(lines, i, "YAML list line");
        const item = /^\s*-\s+(.*)$/.exec(next);
        if (!item) break;
        items.push(unquote(requiredCapture(item, 1, "YAML list item").trim()));
        i++;
      }
      meta[key] = items.length ? items : rest === "[]" ? [] : "";
      continue;
    }
    if (rest.startsWith("[") && rest.endsWith("]")) {
      meta[key] = parseInlineList(rest);
      continue;
    }
    meta[key] = unquote(rest.trim());
  }
  return meta;
}

function parseInlineList(raw: string): string[] {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(",").map((s) => unquote(s.trim()));
}

function unquote(s: string): string {
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    return s.slice(1, -1);
  }
  return s;
}

/** Build a catalog row from a filename + file contents (metadata only). */
export function postMetaFromSource(filename: string, source: string): BlogPostMeta {
  const slug = filename.replace(/\.md$/i, "");
  const { meta } = parseFrontmatter(source);
  const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(slug);
  const tags = Array.isArray(meta.tags)
    ? meta.tags.map(String)
    : typeof meta.tags === "string" && meta.tags
      ? [meta.tags]
      : [];
  const rawDate = valueText(meta.date || dateMatch?.[1] || "");
  return {
    slug,
    path: `blog/${filename}`,
    title: valueText(meta.title || slug),
    date: normalizeBlogDate(rawDate) || rawDate,
    author: meta.author != null && meta.author !== "" ? valueText(meta.author) : undefined,
    session: meta.session != null && meta.session !== "" ? valueText(meta.session) : undefined,
    pr: meta.pr != null && meta.pr !== "" ? valueText(meta.pr) : undefined,
    tags,
    summary: valueText(meta.summary || "").trim(),
  };
}
