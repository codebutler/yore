// Browser — a windowed web browser. URL bar accepts:
//   - http(s)://...        → iframe loads the URL directly (may be blocked
//                            by X-Frame-Options, that's the site's call)
//   - file:///Pages/foo.md → fetched via VFS, markdown rendered to HTML,
//                            shown via srcdoc
//   - file:///Pages/foo.html → iframe.src = the underlying static file URL
//                              so the page's own scripts/CSS work naturally
// Bare VFS paths (e.g. /Pages/about.md) are accepted as a convenience and
// normalized to file:// form. Back/forward keep a stack; refresh re-
// navigates the current entry. Listens for `cb-open-page` (dispatched by
// the desktop/Finder on a type='page' alias double-click).
//
// Markdown renderer is intentionally minimal — paragraphs, headings, bold,
// links, inline images. The content rendered through it (about.md) is
// small and stable; if we ever need full CommonMark we can swap in a lib.

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { mountApp } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';
import { resolveAlias, stat as vfsStat } from '../../vfs/index.js';

let win = null;
let frame = null;
let urlInput = null;
let backBtn = null;
let forwardBtn = null;
const back = [];
const forward = [];
let current = null; // { url, label } where url is what the user typed/clicked

export function isBrowserVisible() {
  return !!(win && !win.classList.contains('minimized'));
}

let mountPromise = null;
export function ensureMounted() {
  if (mountPromise) return mountPromise;
  mountPromise = mountApp({
    title: 'Browser',
    minimized: true,
    body: () => loadTemplate('templates/browser.html', 'tpl-browser'),
  }).then(w => {
    win = w;
    frame      = w.querySelector('.browser-frame');
    urlInput   = w.querySelector('.browser-url');
    backBtn    = w.querySelector('.browser-nav[data-action="back"]');
    forwardBtn = w.querySelector('.browser-nav[data-action="forward"]');
    const reloadBtn = w.querySelector('.browser-nav[data-action="reload"]');
    const goBtn     = w.querySelector('.browser-nav[data-action="go"]');
    const form      = w.querySelector('.browser-url-form');

    backBtn.addEventListener('click', goBack);
    forwardBtn.addEventListener('click', goForward);
    reloadBtn.addEventListener('click', () => { if (current) load(current.url); });
    goBtn.addEventListener('click', (e) => { e.preventDefault(); submit(); });
    form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });

    updateNavButtons();
  });
  return mountPromise;
}

export async function showBrowser(opts) {
  await ensureMounted();
  showWindowGroup(win);
  const url = opts && opts.url;
  if (url) {
    await navigate(url);
  } else if (!current) {
    setBlank();
  }
}

export function hideBrowser() {
  if (win) hideWindowGroup(win);
}

function setBlank() {
  frame.removeAttribute('src');
  frame.srcdoc = `<!doctype html><html><head><style>
    body { font-family: 'Geist Mono', monospace; padding: 32px; color: rgb(40 60 120 / 0.6); background: #f2f6fa; }
    @media (prefers-color-scheme: dark) {
      body { color: rgb(180 215 255 / 0.7); background: #151e2c; }
    }
  </style></head><body>about:blank</body></html>`;
  urlInput.value = '';
  setWindowLabel(null);
}

function submit() {
  const value = urlInput.value.trim();
  if (!value) return;
  navigate(value);
}

async function navigate(url) {
  // Push current onto back stack before changing.
  if (current && current.url !== url) {
    back.push(current);
    forward.length = 0;
  }
  current = { url, label: null };
  updateNavButtons();
  await load(url);
}

async function goBack() {
  if (back.length === 0) return;
  if (current) forward.push(current);
  current = back.pop();
  updateNavButtons();
  await load(current.url);
}

async function goForward() {
  if (forward.length === 0) return;
  if (current) back.push(current);
  current = forward.pop();
  updateNavButtons();
  await load(current.url);
}

function updateNavButtons() {
  if (backBtn)    backBtn.disabled    = back.length === 0;
  if (forwardBtn) forwardBtn.disabled = forward.length === 0;
}

async function load(url) {
  urlInput.value = url;

  if (/^https?:\/\//i.test(url)) {
    setWindowLabel(url);
    frame.removeAttribute('srcdoc');
    frame.src = url;
    return;
  }

  if (url.startsWith('/')) {
    let entry = null;
    try { entry = await resolveAlias(url) ?? await vfsStat(url); }
    catch (e) { /* fall through to not-found */ }
    if (entry && entry.type === 'page' && entry.file) {
      setWindowLabel(entry.title || entry.name);
      if (entry.file.endsWith('.md')) {
        await loadMarkdown(entry.file);
      } else {
        frame.removeAttribute('srcdoc');
        frame.src = entry.file;
      }
      return;
    }
    showNotFound(url);
    return;
  }

  // Bare token — treat as a search-like fallback by trying https://
  navigate('https://' + url);
}

async function loadMarkdown(fileUrl) {
  let text;
  try {
    const res = await fetch(fileUrl);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    text = await res.text();
  } catch (err) {
    showNotFound(fileUrl);
    return;
  }
  const html = mdToHtml(text);
  frame.removeAttribute('src');
  frame.srcdoc = wrapMarkdownHtml(html);
}

function setWindowLabel(label) {
  if (!win) return;
  const titleEl = win.querySelector('.cb-title');
  if (!titleEl) return;
  const node = titleEl.firstChild;
  if (!node) return;
  node.nodeValue = label ? 'BROWSER — ' + label.toUpperCase() : 'BROWSER';
}

function showNotFound(url) {
  setWindowLabel('Not found');
  frame.removeAttribute('src');
  frame.srcdoc = `<!doctype html><html><head><style>
    body { font-family: 'Geist Mono', monospace; padding: 32px; color: rgb(40 60 120 / 0.7); background: #f2f6fa; }
    code { background: rgb(40 70 140 / 0.08); padding: 2px 6px; border-radius: 2px; }
    @media (prefers-color-scheme: dark) {
      body { color: rgb(180 215 255 / 0.85); background: #151e2c; }
      code { background: rgb(120 180 255 / 0.1); }
    }
  </style></head><body>
    <h2>Not found</h2>
    <p><code>${escapeHtml(url)}</code> could not be loaded.</p>
  </body></html>`;
}

// ── Minimal markdown → HTML ──────────────────────────────────────────────

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function inline(s) {
  // Escape first, then re-introduce markdown structures as HTML.
  let out = escapeHtml(s);
  // Images: ![alt](src)
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, src) =>
    `<img src="${src}" alt="${alt}">`);
  // Links: [text](url)
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) =>
    `<a href="${href}">${text}</a>`);
  // Bold: **text**
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Italic: *text* (single asterisks not adjacent to another *)
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  // Inline code: `text`
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  return out;
}

function mdToHtml(md) {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  const flushPara = () => {
    if (para.length === 0) return;
    out.push('<p>' + inline(para.join(' ')) + '</p>');
    para = [];
  };
  for (const line of lines) {
    if (line.trim() === '') { flushPara(); continue; }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      flushPara();
      const level = h[1].length;
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      continue;
    }
    para.push(line.trim());
  }
  flushPara();
  return out.join('\n');
}

function wrapMarkdownHtml(bodyHtml) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;500;600&family=Workbench&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/tokens.css">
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
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

// Desktop / Finder double-click on a page entry routes here.
document.addEventListener('cb-open-page', (e) => {
  const path = e.detail?.path;
  if (path) showBrowser({ url: path });
});
