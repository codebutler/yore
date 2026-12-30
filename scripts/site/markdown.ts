// Markdown to a page's HTML and the list of places inside it.

import { Marked, type MarkedToken, type Token, type Tokens } from "marked";
import { escapeHtml, textOf } from "./html.ts";

/** A heading listed under "On this page". */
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
  /** API pages: members (H3) are listed too, and the summary table that repeats
   *  them is dropped. */
  readonly members?: boolean;
  /** Prefix for heading ids, when one HTML page holds two documents. */
  readonly idPrefix?: string;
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
  const { rewriteUrl, members = false, idPrefix = "" } = options;
  const ids = new Map<Tokens.Heading, string>();
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading(token) {
        const tag = `h${String(Math.max(2, token.depth))}`;
        const id = escapeHtml(ids.get(token) ?? "");
        // The heading links to itself, so a link inside it would nest.
        const label = this.parser.parseInline(token.tokens).replace(/<\/?a\b[^>]*>/g, "");
        return `<${tag} id="${id}"><a href="#${id}">${label}</a></${tag}>\n`;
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

  const blocks = tokens.map(known).filter((token) => token.type !== "space");
  let title = "";
  const [opening] = blocks;
  if (opening?.type === "heading" && opening.depth === 1) {
    title = marked.Parser.parseInline(opening.tokens);
    blocks.shift();
  }
  const marks: Mark[] = [];
  for (const token of blocks) {
    if (token.type !== "heading" || token.depth > (members ? 3 : 2)) continue;
    marks.push({
      id: ids.get(token) ?? "",
      label: textOfInline(token.tokens),
      level: token.depth === 3 ? 3 : 2,
    });
  }
  const memberNames = new Set(marks.flatMap((mark) => (mark.level === 3 ? [mark.label] : [])));
  const shown = blocks.filter((token, i) => {
    if (!members) return true;
    const before = blocks[i - 1];
    if (token.type === "code" && token.lang === "text" && before?.type === "heading") {
      token.lang = SIGNATURE;
    }
    // A summary of members that all have a place of their own says it twice.
    return !(
      isMemberTable(token) &&
      token.rows.every((row) => row[0] && memberNames.has(textOfInline(row[0].tokens)))
    );
  });
  const html = marked
    .parser(shown)
    .replace(/<table>/g, '<div class="tablewrap"><table>')
    .replace(/<\/table>/g, "</table></div>")
    .replace(/<img /g, '<img loading="lazy" decoding="async" ')
    .replace(/<(audio|video) /g, '<$1 preload="metadata" ')
    .trim();
  return { title, html, marks };
}
