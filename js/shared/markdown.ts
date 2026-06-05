// Pure markdown/HTML document shell — string in, string out, no DOM, no marked,
// so it imports cleanly under `bun test`. The actual markdown→HTML pass (the
// vendored `marked`) is lazy-loaded host-side by the pc-os/markdown capability;
// this file owns only the escape + the standalone-document wrapper the capability
// feeds an `<iframe sandbox="">` srcdoc. Because the sandbox is an opaque origin,
// it cannot link the page's css/tokens.css — the theme token VALUES are inlined
// into the iframe's own :root by the caller (tokenCss).

/** Escape the five HTML-significant characters for safe text interpolation. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

/** True for raw-HTML document paths (.html / .htm) — rendered verbatim (no
 *  markdown pass), only the chrome wrapper applies. Anything else is markdown. */
export function isHtmlPath(path: string | null | undefined): boolean {
  return /\.html?$/i.test(path ?? "");
}

/**
 * Wrap rendered body HTML in a standalone, themed document for a sandboxed
 * preview iframe. `tokenCss` is a pre-resolved `:root { --c-fg: …; … }` block
 * (concrete values, not `css/tokens.css` links — the sandbox can't fetch it);
 * the body CSS then references those vars exactly as the main app does, so the
 * preview flips with the active theme. Style block mirrors v1 markdown.js.
 */
export function wrapMarkdownDoc(bodyHtml: string, tokenCss: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;500;600&family=VT323&family=Workbench&display=swap" rel="stylesheet">
<style>
  :root { ${tokenCss} }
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
