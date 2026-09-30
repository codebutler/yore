// Markdown → HTML rendering, shared by Surf (file viewer) and Text (live
// preview panel). Backed by the vendored `marked` (GFM: tables, fenced
// code, task lists, autolinks). Pure string in, string out — no DOM, no
// storage — so it imports cleanly under `bun test`. Output is rendered
// into a sandboxed iframe by both consumers, so raw-HTML passthrough can't
// execute and no separate sanitizer is needed.

/**
 * Markdown to HTML: the converter Text's preview, Surf and Beacon use, and the page around it.
 *
 * GitHub-flavoured: tables, fenced code, task lists and autolinks. `toHtml`
 * converts; `page` (or `pageDocument`) wraps the result in the desktop's
 * document look, for a web view or a page a program serves.
 *
 * @example
 * ```wren
 * import "lib/markdown" for Markdown
 * System.print(Markdown.toHtml("# Hi").trim()) //> <h1>Hi</h1>
 * System.print(Markdown.escapeHtml("a < b")) //> a &lt; b
 * ```
 *
 * @wren-service
 */

import { marked } from "../../vendor/marked/marked.mjs";
import { SCROLLBAR_CSS } from "../platform/renderer/base-styles.ts";

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * `s` with the characters HTML reads as markup (`& < > " '`) written as entities.
 *
 * @example
 * ```wren
 * import "lib/markdown" for Markdown
 * System.print(Markdown.escapeHtml("<b>\"x\"</b>")) //> &lt;b&gt;&quot;x&quot;&lt;/b&gt;
 * ```
 */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c: string) => HTML_ESCAPES[c] ?? c);
}

/**
 * Markdown text as HTML.
 *
 * Raw HTML in the text passes through, so show the result in a web view
 * (which cannot run its scripts), not as trusted markup.
 *
 * @example
 * ```wren
 * import "lib/markdown" for Markdown
 * System.print(Markdown.toHtml("**bold** and `code`").trim())
 * //> <p><strong>bold</strong> and <code>code</code></p>
 * ```
 *
 * @wren-name toHtml
 */
export function mdToHtml(md: string): string {
  // Synchronous by default (no `async` option); GFM is on by default.
  return marked.parse(md ?? "") as string;
}

// The markdown content stylesheet for the sandboxed-iframe document
// (`wrapMarkdownHtml` puts the `.md-doc` class on <body>): Text preview,
// Surf, Spin and Beacon, which render user/remote content. In-process
// documents (Help) use the toolkit's MarkdownView instead, whose default
// `DOCUMENT_LOOK` (sdk/gui/internal/widgets/markdown-view.ts) carries these
// same metrics as typed values — keep the two in step.
/** The stylesheet of a Markdown page: the `.md-doc` document look `page` applies. */
export const MARKDOWN_CSS = `
  .md-doc {
    font-family: 'Cairo', sans-serif;
    font-size: 16px;
    /* Pinned so the look never picks up an inherited chrome tracking. */
    letter-spacing: normal;
    line-height: 1.55;
    padding: 32px 40px;
    max-width: 680px;
    color: rgb(var(--c-fg));
    background: var(--bg-window, #f2f6fa);
  }
  h1, h2, h3 {
    font-family: 'Workbench', monospace;
    color: rgb(var(--c-accent));
    margin: 0 0 16px;
    letter-spacing: 0.04em;
  }
  h1 { font-size: 28px; }
  h2 { font-size: 22px; }
  h3 { font-size: 18px; }
  p { margin: 0 0 14px; }
  ul, ol { margin: 0 0 14px; padding-left: 28px; }
  li { margin: 0 0 4px; }
  a { color: rgb(var(--c-accent)); }
  strong { color: rgb(var(--c-fg)); font-weight: 600; }
  img { vertical-align: -3px; height: 1.1em; width: auto; margin: 0 2px; }
  img[src$=".png"], img[src$=".webp"] { border-radius: 2px; }
  code {
    font-family: var(--font-mono);
    letter-spacing: 0;
    background: rgb(var(--c-accent) / 0.08);
    padding: 1px 6px;
    border-radius: 2px;
    font-size: 0.92em;
  }
  h4, h5, h6 {
    font-family: 'Workbench', monospace;
    color: rgb(var(--c-accent));
    margin: 0 0 12px;
    letter-spacing: 0.04em;
  }
  h4 { font-size: 16px; }
  h5 { font-size: 14px; }
  h6 { font-size: 13px; opacity: 0.8; }
  li > ul, li > ol { margin: 4px 0 0; }
  blockquote {
    margin: 0 0 14px;
    padding: 2px 16px;
    border-left: 3px solid rgb(var(--c-accent) / 0.5);
    color: rgb(var(--c-fg) / 0.8);
  }
  hr { border: 0; border-top: 1px solid rgb(var(--c-fg) / 0.2); margin: 20px 0; }
  pre {
    margin: 0 0 14px;
    padding: 12px 14px;
    background: rgb(var(--c-accent) / 0.08);
    border-radius: 4px;
    overflow-x: auto;
  }
  /* Fenced code blocks: the <pre> owns the block backdrop, so the inner
     <code> drops the inline pill styling. */
  pre code { background: none; padding: 0; font-size: 0.88em; line-height: 1.45; }
  table { border-collapse: collapse; margin: 0 0 14px; font-size: 0.95em; }
  th, td { border: 1px solid rgb(var(--c-fg) / 0.2); padding: 5px 10px; text-align: left; }
  th { background: rgb(var(--c-accent) / 0.1); font-weight: 600; }
  del { opacity: 0.6; }
  li > input[type="checkbox"] { margin-right: 6px; vertical-align: middle; }
`;

// Long-form ARTICLE chrome, layered on top of MARKDOWN_CSS by readers that
// display whole posts rather than inline documentation (Beacon). Two things
// differ from the base sheet: media are real figures, not inline icons
// (MARKDOWN_CSS pins `img` to 1.1em so a badge in a Help paragraph sits on
// the text baseline), and a post's meta header / tag pills get styled.
//
// This is READER-side styling and applies to every post whatever backend it
// came from — a P2P markdown post and an RSS item from any feed are styled by
// the same rules. A feed only has to emit semantic markup (`.blog-meta`,
// `.blog-tags`/`.blog-tag`); it must not inline its own look.
/** Extra styles for a whole article (Beacon's posts): real figures, a meta line, tag pills. Pass it to `page`. */
export const ARTICLE_CSS = `
  .md-doc img {
    height: auto;
    max-width: 100%;
    width: auto;
    display: block;
    margin: 14px 0;
    vertical-align: middle;
    border: 1px solid rgb(var(--c-fg) / 0.2);
    border-radius: 2px;
    background: rgb(var(--c-fg) / 0.04);
  }
  .md-doc audio,
  .md-doc video {
    display: block;
    max-width: 100%;
    margin: 14px 0;
  }
  .md-doc .blog-meta {
    font-family: 'VT323', monospace;
    font-size: 14px;
    letter-spacing: normal;
    color: rgb(var(--c-fg) / 0.7);
    margin: -8px 0 18px;
    padding-bottom: 10px;
    border-bottom: 1px solid rgb(var(--c-fg) / 0.15);
  }
  .md-doc .blog-meta a { color: rgb(var(--c-accent)); }
  .md-doc .blog-tags { margin: 0 0 14px; }
  .md-doc .blog-tag {
    display: inline-block;
    font-family: 'VT323', monospace;
    font-size: 13px;
    letter-spacing: normal;
    padding: 1px 8px;
    margin: 0 6px 4px 0;
    border-radius: 2px;
    background: rgb(var(--c-accent) / 0.12);
    color: rgb(var(--c-accent));
  }
`;

/**
 * A whole HTML document around `bodyHtml`: the desktop's fonts, colours and Markdown look, plus `extraCss`.
 *
 * @example
 * ```wren
 * import "lib/markdown" for Markdown
 * var doc = Markdown.page(Markdown.toHtml("# Notes"), Markdown.ARTICLE_CSS)
 * System.print(doc.startsWith("<!doctype html>")) //> true
 * ```
 *
 * @wren-name page
 */
export function wrapMarkdownHtml(bodyHtml: string, extraCss = ""): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="css/fonts.css">
<link rel="stylesheet" href="css/tokens.css">
<style>${SCROLLBAR_CSS}</style>
<style>
  html, body { margin: 0; padding: 0; }
${MARKDOWN_CSS}
${extraCss}
</style>
</head>
<body class="md-doc">
${bodyHtml}
</body>
</html>`;
}

/** Whether a page body is HTML already (else it is Markdown). */
export interface PageDocOptions {
  html?: boolean;
}

/**
 * Whether `path` names an HTML page (`.html`, `.htm`) rather than a Markdown one.
 *
 * Pages with these extensions are authored as raw HTML and shown without
 * the Markdown pass (the page look still applies).
 *
 * @example
 * ```wren
 * import "lib/markdown" for Markdown
 * System.print(Markdown.isHtmlPath("/Home/Site/index.html")) //> true
 * System.print(Markdown.isHtmlPath("/Home/Site/about.md")) //> false
 * ```
 */
export function isHtmlPath(path: string): boolean {
  return /\.html?$/i.test(String(path || ""));
}

/**
 * A web page's body in the page look: Markdown is converted first, HTML (`html` true) goes in as it is.
 *
 * A served page's `<?wren ?>` scripts have already run by the time a page
 * is wrapped, so this is display only.
 *
 * @example
 * ```wren
 * import "lib/markdown" for Markdown
 * System.print(Markdown.pageDocument("<p>hi</p>", {"html": true}).contains("<p>hi</p>")) //> true
 * ```
 *
 * @wren-name pageDocument
 */
export function wrapPageDoc(body: string, { html = false }: PageDocOptions = {}): string {
  return wrapMarkdownHtml(html ? body : mdToHtml(body));
}
