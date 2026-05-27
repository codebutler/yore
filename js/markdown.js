// Markdown → HTML rendering, shared by Surf (file viewer) and Text (live
// preview panel). Backed by the vendored `marked` (GFM: tables, fenced
// code, task lists, autolinks). Pure string in, string out — no DOM, no
// storage — so it imports cleanly under `bun test`. Output is rendered
// into a sandboxed iframe by both consumers, so raw-HTML passthrough can't
// execute and no separate sanitizer is needed.

import { marked } from "../vendor/marked/marked.mjs";

export function escapeHtml(s) {
  return s.replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c],
  );
}

export function mdToHtml(md) {
  // Synchronous by default (no `async` option); GFM is on by default.
  return /** @type {string} */ (marked.parse(md ?? ""));
}

export function wrapMarkdownHtml(bodyHtml) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;500;600&family=VT323&family=Workbench&display=swap" rel="stylesheet">
<link rel="stylesheet" href="css/tokens.css">
<style>
  html, body { margin: 0; padding: 0; }
  body {
    font-family: 'Cairo', sans-serif;
    font-size: 16px;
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
    font-family: 'Geist Mono', monospace;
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
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

// True for .html / .htm paths. Pages with these extensions are authored as
// raw HTML and rendered without the Markdown pass (the chrome wrapper still
// applies); anything else is treated as Markdown.
export function isHtmlPath(path) {
  return /\.html?$/i.test(String(path || ""));
}

// Wrap a page body in the standard chrome. Markdown bodies go through the
// converter; HTML bodies are inserted as-is — their `<?wren ?>` scripts have
// already run server-side by the time we get here, so this is pure display.
export function wrapPageDoc(body, { html = false } = {}) {
  return wrapMarkdownHtml(html ? body : mdToHtml(body));
}
