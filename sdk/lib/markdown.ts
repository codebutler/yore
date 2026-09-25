// Markdown → HTML rendering, shared by Surf (file viewer) and Text (live
// preview panel). Backed by the vendored `marked` (GFM: tables, fenced
// code, task lists, autolinks). Pure string in, string out — no DOM, no
// storage — so it imports cleanly under `bun test`. Output is rendered
// into a sandboxed iframe by both consumers, so raw-HTML passthrough can't
// execute and no separate sanitizer is needed.

import { marked } from "../vendor/marked/marked.mjs";
import { SCROLLBAR_CSS } from "../sdk/platform/renderer/base-styles.ts";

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

export function mdToHtml(md: string) {
  // Synchronous by default (no `async` option); GFM is on by default.
  return marked.parse(md ?? "") as string;
}

// The markdown content stylesheet, rooted on a `.md-doc` container class so
// ONE copy of the rules styles both render targets: the sandboxed-iframe
// document (`wrapMarkdownHtml` puts the class on <body> — Text preview, Surf,
// Spin, Beacon, which render user/remote content) and an in-process WebView's
// nested shadow root (a wrapper <div class="md-doc"> carries it — Help, which
// renders trusted in-app content; issue #510). The element rules stay bare:
// both targets are their own selector scope (a document / a shadow root), so
// they can't leak. Fonts and theme tokens need no <link> in the WebView case —
// @font-face and :root custom properties from the main document reach through
// shadow boundaries.
export const MARKDOWN_CSS = `
  .md-doc {
    font-family: 'Cairo', sans-serif;
    font-size: 16px;
    /* An iframe document starts from UA defaults; an in-process WebView
       INHERITS through the shadow boundary (help) — base.css's chrome
       letter-spacing would widen the text, so pin it to the iframe look. */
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

export function wrapMarkdownHtml(bodyHtml: string | Promise<string>, extraCss = "") {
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

// True for .html / .htm paths. Pages with these extensions are authored as
// raw HTML and rendered without the Markdown pass (the chrome wrapper still
// applies); anything else is treated as Markdown.
export function isHtmlPath(path: string) {
  return /\.html?$/i.test(String(path || ""));
}

// Wrap a page body in the standard chrome. Markdown bodies go through the
// converter; HTML bodies are inserted as-is — their `<?wren ?>` scripts have
// already run server-side by the time we get here, so this is pure display.
export function wrapPageDoc(body: string, { html = false } = {}) {
  return wrapMarkdownHtml(html ? body : mdToHtml(body));
}
