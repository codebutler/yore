// Markdown to the site's page layout: every section is one grid row, with its
// heading in the left margin and its text beside it, like a printed manual.

import { Marked, type MarkedToken, type Token, type Tokens } from "marked";
import { escapeHtml, textOf } from "./html.ts";

/** A heading in the margin, listed in the page's own column. */
export interface Mark {
  readonly id: string;
  readonly label: string;
  readonly level: 2 | 3;
}

export interface RenderedPage {
  /** The page's own H1, as inline HTML; empty when it has none. */
  readonly title: string;
  readonly html: string;
  readonly marks: readonly Mark[];
}

export interface PageOptions {
  /** Rewrites every link and media address, in Markdown and in raw HTML. */
  readonly rewriteUrl: (url: string) => string;
  /** API pages: a member (H3) hangs in the margin too, and the summary table
   *  that repeats the members is dropped. */
  readonly members?: boolean;
  /** Prefix for heading ids, when one HTML page holds two documents. */
  readonly idPrefix?: string;
  /** Extra HTML for the margin beside the opening text. */
  readonly side?: string;
}

/** The anchor GitHub gives a heading, so links written for GitHub work here:
 *  punctuation goes, each space becomes a hyphen, and hyphens are not joined
 *  (`1. Goals & non-goals` is `1-goals--non-goals`). */
export function githubSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

const KEYWORDS = new Set(
  (
    "as async await class const construct else export extends false for foreign from function if " +
    "import in interface is let new null readonly record return static true type var while"
  ).split(" "),
);
const CODE_PARTS =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|([A-Za-z_$][\w$]*)|([^A-Za-z_$"'`/]+|[\s\S])/g;

/** Listings as a printed manual sets them: bold keywords, grey comments. */
export function highlightCode(code: string): string {
  return code.replace(
    CODE_PARTS,
    (whole, comment: string | undefined, _string: string | undefined, word: string | undefined) => {
      const html = escapeHtml(whole);
      if (comment !== undefined) return `<i>${html}</i>`;
      return word !== undefined && KEYWORDS.has(word) ? `<b>${html}</b>` : html;
    },
  );
}

const HIGHLIGHTED = new Set(["ts", "tsx", "typescript", "js", "jsx", "javascript", "wren"]);
/** Set by `renderPage` on the code block that opens an API member. */
const SIGNATURE = "yore-signature";

/** marked types its tokens as a union that also admits any extension's; this
 *  parser has none. */
const known = (token: Token): MarkedToken => token as MarkedToken;

function isMemberTable(token: MarkedToken): token is Tokens.Table {
  return (
    token.type === "table" &&
    token.header[0]?.text === "Member" &&
    token.header[1]?.text === "Summary"
  );
}

/** Render one document. */
export function renderPage(markdown: string, options: PageOptions): RenderedPage {
  const { rewriteUrl, members = false, idPrefix = "", side = "" } = options;
  const ids = new Map<Tokens.Heading, string>();
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading(token) {
        const level = String(Math.max(2, token.depth));
        return `<h${level} id="${escapeHtml(ids.get(token) ?? "")}">${this.parser.parseInline(token.tokens)}</h${level}>\n`;
      },
      code({ text, lang }) {
        if (lang === SIGNATURE) return `<pre class="sig"><code>${escapeHtml(text)}</code></pre>\n`;
        const name = lang?.split(/\s/)[0] ?? "";
        const body = HIGHLIGHTED.has(name) ? highlightCode(text) : escapeHtml(text);
        return `<pre><code${name ? ` class="language-${escapeHtml(name)}"` : ""}>${body}</code></pre>\n`;
      },
    },
  });

  const tokens = marked.lexer(markdown);
  const textOfInline = (inline: Token[]): string => textOf(marked.Parser.parseInline(inline));
  void marked.walkTokens(tokens, (raw) => {
    const token = known(raw);
    if (token.type === "link" || token.type === "image") {
      token.href = rewriteUrl(token.href);
    } else if (token.type === "html") {
      token.text = token.text.replace(
        /(\b(?:src|href)\s*=\s*)(["'])([^"']+)\2/gi,
        (_whole, attr: string, quote: string, url: string) =>
          `${attr}${quote}${escapeHtml(rewriteUrl(url))}${quote}`,
      );
    }
  });
  const used = new Set<string>();
  void marked.walkTokens(tokens, (raw) => {
    const token = known(raw);
    if (token.type !== "heading") return;
    const base = githubSlug(textOfInline(token.tokens)) || "section";
    let id = base;
    for (let n = 1; used.has(id); n++) id = `${base}-${String(n)}`;
    used.add(id);
    ids.set(token, idPrefix + id);
  });

  const html = (list: Token[]): string =>
    marked
      .parser(list)
      .replace(/<table>/g, '<div class="tablewrap"><table>')
      .replace(/<\/table>/g, "</table></div>")
      .replace(/<img /g, '<img loading="lazy" decoding="async" ')
      .replace(/<(audio|video) /g, '<$1 preload="metadata" ')
      .trim();

  // Cut at every margin heading.
  interface Section {
    heading?: Tokens.Heading;
    level: 2 | 3;
    body: MarkedToken[];
  }
  let title = "";
  const lead: Section = { level: 2, body: [] };
  const sections: Section[] = [lead];
  for (const token of tokens.map(known)) {
    if (token.type === "heading" && token.depth === 1 && !title && sections.length === 1) {
      title = marked.Parser.parseInline(token.tokens);
    } else if (token.type === "heading" && token.depth <= (members ? 3 : 2)) {
      sections.push({ heading: token, level: token.depth === 3 ? 3 : 2, body: [] });
    } else {
      sections.at(-1)?.body.push(token);
    }
  }

  const memberNames = new Set(
    sections.flatMap((s) => (s.heading && s.level === 3 ? [textOfInline(s.heading.tokens)] : [])),
  );
  const marks: Mark[] = [];
  const rows: string[] = [];
  for (const { heading, level, body } of sections) {
    let shown = body;
    if (members && level === 2) {
      shown = body.filter(
        (t) =>
          !isMemberTable(t) ||
          !t.rows.every((row) => row[0] && memberNames.has(textOfInline(row[0].tokens))),
      );
    } else if (level === 3) {
      const first = body.find((t) => t.type !== "space");
      if (first?.type === "code" && first.lang === "text") first.lang = SIGNATURE;
    }
    const text = html(shown);
    if (!heading) {
      if (text || side) rows.push(row("", side, text));
      continue;
    }
    const id = ids.get(heading) ?? "";
    const tag = `h${String(level)}`;
    // The heading links to itself, so a link inside it would nest.
    const label = marked.Parser.parseInline(heading.tokens).replace(/<\/?a\b[^>]*>/g, "");
    marks.push({ id, label: textOf(label), level });
    rows.push(
      row(
        ` l${String(level)}${text ? "" : " bare"}`,
        `<${tag} id="${escapeHtml(id)}"><a href="#${escapeHtml(id)}">${label}</a></${tag}>`,
        text,
      ),
    );
  }
  return { title, html: rows.join("\n"), marks };
}

function row(classes: string, side: string, body: string): string {
  return `<section class="part${classes}"><div class="side">${side}</div><div class="body">${body}</div></section>`;
}
