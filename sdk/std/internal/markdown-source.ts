// Standalone Markdown → HTML documents for export and served web pages. Backed by the vendored `marked` (GFM: tables, fenced
// code, task lists, autolinks). Pure string in, string out — no DOM, no
// storage — so it imports cleanly under `bun test`. Output is rendered
// into a sandboxed iframe by both consumers, so raw-HTML passthrough can't
// execute and no separate sanitizer is needed.

import { marked } from "../../../vendor/marked/marked.mjs";

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c: string) => HTML_ESCAPES[c] ?? c);
}

export function mdToHtml(md: string | null | undefined): string {
  // GFM is on by default; this export deliberately uses the synchronous parser.
  return marked.parse(md ?? "", { async: false });
}

/** HTML tokens require an HTML reader, including inline tags and nested blocks.
 * Code, escaped tags and autolinks are not HTML tokens. */
export function markdownContainsHtml(md: string | null | undefined): boolean {
  let found = false;
  // This callback is synchronous and returns undefined; the walker
  // result list therefore contains no asynchronous work to retain.
  void marked.walkTokens(marked.lexer(md ?? ""), (token: { type: string; raw: string }) => {
    if (token.type === "html" && token.raw.replace(/<!--[\s\S]*?-->/g, "").trim()) found = true;
  });
  return found;
}

// The markdown content stylesheet for the sandboxed-iframe document
// (`wrapMarkdownHtml` puts the `.md-doc` class on <body>): HTML readers,
// Surf, Spin and HTML articles, which render user/remote content. In-process
// documents (Help) use the toolkit's MarkdownView instead, whose default
// `DOCUMENT_LOOK` (sdk/gui/internal/widgets/markdown-view.ts) carries these
// same metrics as typed values — keep the two in step.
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
  img { max-width: 100%; margin: 0 2px; }
  /* One that names only its height keeps it. */
  img[width], img:not([height]) { height: auto; }
  img[height]:not([width]) { object-fit: contain; }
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
// differ from the base sheet: a picture is a framed figure of its own, not a
// part of its line, and a post's meta header / tag pills get styled.
//
// This is READER-side styling and applies to every post whatever backend it
// came from — a P2P markdown post and an RSS item from any feed are styled by
// the same rules. A feed only has to emit semantic markup (`.blog-meta`,
// `.blog-tags`/`.blog-tag`); it must not inline its own look.
export const ARTICLE_CSS = `
  .md-doc img {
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

export function wrapMarkdownHtml(
  bodyHtml: string,
  extraCss = "",
  assets?: { fonts: string; title?: string },
) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
${assets?.title ? `<title>${escapeHtml(assets.title)}</title>` : ""}
${
  assets
    ? `<link data-yore-fonts rel="stylesheet" href="${escapeHtml(assets.fonts)}">`
    : `<link rel="stylesheet" href="sdk/platform/renderer/dom/styles/fonts.css">
<link rel="stylesheet" href="sdk/platform/renderer/dom/styles/theme-colors.css">`
}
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

// True for .html / .htm paths. Pages with these extensions are authored as
// raw HTML and rendered without the Markdown pass (the chrome wrapper still
// applies); anything else is treated as Markdown.
export function isHtmlPath(path: string) {
  return /\.html?$/i.test(path || "");
}

// Wrap a page body in the standard chrome. Markdown bodies go through the
// converter; HTML bodies are inserted as-is — their `<?wren ?>` scripts have
// already run server-side by the time we get here, so this is pure display.
export function wrapPageDoc(body: string, { html = false } = {}) {
  return wrapMarkdownHtml(html ? body : mdToHtml(body));
}

export function renderWebDocument(body: string, path: string, title = ""): string {
  if (isHtmlPath(path) && /^\s*<(!doctype\b|html\b)/i.test(body)) return body;
  return wrapMarkdownHtml(isHtmlPath(path) ? body : mdToHtml(body), "", {
    fonts: `/.yore/fonts.css`,
    title,
  });
}
