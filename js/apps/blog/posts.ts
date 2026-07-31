// Pure blog-post helpers — frontmatter parsing, index shaping, search.
// Headless-importable (no fetch/DOM) so bun tests and the index builder
// share one implementation.

export interface BlogPostMeta {
  /** Filename without `.md`, e.g. `2026-07-31-win2k-login-layout`. */
  slug: string;
  /** Repo-relative path, e.g. `blog/2026-07-31-win2k-login-layout.md`. */
  path: string;
  title: string;
  date: string;
  author?: string;
  session?: string;
  pr?: string;
  tags: string[];
  summary: string;
  /**
   * Lowercased plain-text body for full-text search (built by
   * `build:blog-index`). Omitted/empty on hand-shaped test fixtures.
   */
  text?: string;
}

export interface BlogIndex {
  posts: BlogPostMeta[];
}

export interface ParsedMarkdown {
  meta: Record<string, unknown>;
  body: string;
}

const POST_FILE_RE = /^(\d{4}-\d{2}-\d{2})-.+\.md$/;

/** True for a committed post file (dated slug); skips README and assets. */
export function isBlogPostFilename(name: string): boolean {
  return POST_FILE_RE.test(name);
}

/** Sort newest-first; tie-break by slug descending so the order is stable. */
export function comparePostsNewestFirst(a: BlogPostMeta, b: BlogPostMeta): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  return a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0;
}

/**
 * Split a markdown document into YAML frontmatter + body. Missing or
 * malformed fences yield an empty meta object and the original text as body.
 */
export function parseFrontmatter(source: string): ParsedMarkdown {
  const text = String(source ?? "").replace(/^\uFEFF/, "");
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
    const line = lines[i];
    i++;
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const m = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1];
    const rest = m[2];
    if (rest === ">" || rest === "|") {
      const folded = rest === ">";
      const block: string[] = [];
      while (i < lines.length) {
        const next = lines[i];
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
        const next = lines[i];
        const item = /^\s*-\s+(.*)$/.exec(next);
        if (!item) break;
        items.push(unquote(item[1].trim()));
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

/**
 * Flatten a markdown body to lowercased plain text for the search index.
 * Drops fences/images/link targets but keeps link labels and code contents
 * (identifiers in snippets are often what someone searches for).
 */
export function searchableTextFromBody(body: string): string {
  let s = String(body ?? "");
  // Fenced code → keep inner text, drop the fence markers.
  s = s.replace(/```[\w-]*\r?\n?([\s\S]*?)```/g, " $1 ");
  s = s.replace(/~~~[\w-]*\r?\n?([\s\S]*?)~~~/g, " $1 ");
  // Images gone; links keep their label.
  s = s.replace(/!\[[^\]]*]\([^)]*\)/g, " ");
  s = s.replace(/\[([^\]]*)]\([^)]*\)/g, " $1 ");
  s = s.replace(/\[([^\]]*)]\[[^\]]*]/g, " $1 ");
  // Headings / emphasis / inline code / blockquotes / list markers.
  s = s.replace(/^#{1,6}\s+/gm, "");
  s = s.replace(/^\s*>+\s?/gm, "");
  s = s.replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "");
  s = s.replace(/[*_~`]+/g, "");
  s = s.replace(/\|/g, " ");
  s = s.replace(/^\s*[-*_]{3,}\s*$/gm, " ");
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Build a catalog row from a filename + file contents. */
export function postMetaFromSource(filename: string, source: string): BlogPostMeta {
  const slug = filename.replace(/\.md$/i, "");
  const { meta, body } = parseFrontmatter(source);
  const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(slug);
  const tags = Array.isArray(meta.tags)
    ? meta.tags.map(String)
    : typeof meta.tags === "string" && meta.tags
      ? [String(meta.tags)]
      : [];
  const text = searchableTextFromBody(body);
  return {
    slug,
    path: `blog/${filename}`,
    title: String(meta.title || slug),
    date: String(meta.date || dateMatch?.[1] || ""),
    author: meta.author != null && meta.author !== "" ? String(meta.author) : undefined,
    session: meta.session != null && meta.session !== "" ? String(meta.session) : undefined,
    pr: meta.pr != null && meta.pr !== "" ? String(meta.pr) : undefined,
    tags,
    summary: String(meta.summary || "").trim(),
    ...(text ? { text } : {}),
  };
}

/**
 * Case-insensitive filter across title / summary / tags / slug / author /
 * and the indexed body (`text`). Metadata hits sort before body-only hits;
 * within each group the input order (newest-first) is preserved.
 */
export function filterPosts(posts: readonly BlogPostMeta[], query: string): BlogPostMeta[] {
  const q = query.trim().toLowerCase();
  if (!q) return posts.slice();
  const metaHits: BlogPostMeta[] = [];
  const bodyHits: BlogPostMeta[] = [];
  for (const p of posts) {
    if (postMatchesMeta(p, q)) metaHits.push(p);
    else if (p.text?.includes(q)) bodyHits.push(p);
  }
  return metaHits.concat(bodyHits);
}

function postMatchesMeta(p: BlogPostMeta, q: string): boolean {
  if (p.title.toLowerCase().includes(q)) return true;
  if (p.summary.toLowerCase().includes(q)) return true;
  if (p.slug.toLowerCase().includes(q)) return true;
  if (p.author?.toLowerCase().includes(q)) return true;
  return p.tags.some((t) => t.toLowerCase().includes(q));
}

/**
 * Rewrite relative `src` / `href` in rendered HTML so media resolves under
 * the post's directory (WebView content is rooted at the page URL, not the
 * markdown file). Leaves absolute / scheme / hash / root-absolute URLs alone.
 */
export function rewriteBlogAssetUrls(html: string, postPath: string): string {
  const dir = postPath.replace(/[^/]+$/, ""); // "blog/" or "blog/foo/" — posts live flat under blog/
  return html.replace(
    /\b(src|href)=(["'])([^"']+)\2/gi,
    (full, attr: string, quote: string, url: string) => {
      if (/^(https?:|data:|mailto:|blob:|blog:|#|\/\/)/i.test(url)) return full;
      if (url.startsWith("/")) return full;
      const resolved = resolveRelative(dir, url);
      return `${attr}=${quote}${resolved}${quote}`;
    },
  );
}

/** Resolve a relative URL against a directory prefix (no URL API — nodom-safe). */
export function resolveRelative(dir: string, rel: string): string {
  const baseParts = dir.replace(/\/+$/, "").split("/").filter(Boolean);
  const relParts = rel.split("/");
  const out = baseParts.slice();
  for (const part of relParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join("/");
}

/** Welcome page shown when no post is selected. */
export function welcomeMarkdown(count: number): string {
  const n = Math.max(0, count | 0);
  return `# Development Blog

Narratives behind the work — the goal, the wrong turns, the bug that ate an afternoon, and what we'd tell the next person.

**${n}** post${n === 1 ? "" : "s"} in the archive. Pick one from the list, or search the full text of every post.

These posts live in the repo under \`blog/\` and ship with every build — offline, no feed, no server.
`;
}
