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

// The HTML and stylesheet generation is the DOM renderer's
// (sdk/platform/renderer/dom/markdown-source.ts); this module is its public,
// documented face.
import * as source from "../platform/renderer/dom/markdown-source.ts";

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
  return source.escapeHtml(s);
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
  return source.mdToHtml(md);
}

// The markdown content stylesheet for the sandboxed-iframe document
// (`wrapMarkdownHtml` puts the `.md-doc` class on <body>): Text preview,
// Surf, Spin and Beacon, which render user/remote content. In-process
// documents (Help) use the toolkit's MarkdownView instead, whose default
// `DOCUMENT_LOOK` (sdk/gui/internal/widgets/markdown-view.ts) carries these
// same metrics as typed values — keep the two in step.
/** The stylesheet of a Markdown page: the `.md-doc` document look `page` applies. */
export const MARKDOWN_CSS = source.MARKDOWN_CSS;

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
export const ARTICLE_CSS = source.ARTICLE_CSS;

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
  return source.wrapMarkdownHtml(bodyHtml, extraCss);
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
  return source.isHtmlPath(path);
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
