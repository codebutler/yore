// Quick Look — a transient HUD that previews a VFS entry's contents
// without opening its parent app. Triggered by Space on a selected
// icon (Filer / Desktop) or via the right-click menu.
//
// Single global instance: opening Quick Look for entry B while it's
// already up showing entry A swaps the contents in place. The user
// can keep arrow-navigating the underlying grid; each new selection
// repaints the panel.
//
// Dismiss: Space, Escape, click on the close pill, or click outside
// the panel (anywhere on the dimmed backdrop).
//
// Renderers are per-type and resolve lazily (readById for docs/images,
// fetch() for pages, vfsList for folders). Renderers fall back to a
// metadata card when the type isn't specifically handled — every entry
// has at least a glyph + name + a few properties to show.

import { readById, list as vfsList, resolveAlias } from "./vfs/index.js";
import { paintGlyph, glyphForEntry } from "./icon-glyph.js";
import { pushHandler } from "./keyboard.js";
import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";

// Quick Look chrome — overlay backdrop + popping centered panel. Mounted into
// document.body (above windows, below taskbar via `z-index: var(--z-modal)`)
// so the rules live at the document level. Selectors are unchanged from the
// former css/cb-quick-look.css.
injectGlobalCss(`
.cb-ql-backdrop {
  position: fixed;
  inset: 0;
  z-index: var(--z-modal);
  background: rgb(0 0 0 / 0.18);
  display: flex;
  align-items: center;
  justify-content: center;
  animation: cb-ql-fade 120ms ease-out;
}
.cb-ql-backdrop.closing {
  animation: cb-ql-fade-out 120ms ease-in forwards;
}
@media (prefers-color-scheme: dark) {
  .cb-ql-backdrop { background: rgb(0 0 0 / 0.45); }
}

@keyframes cb-ql-fade {
  from { opacity: 0; }
  to   { opacity: 1; }
}
@keyframes cb-ql-fade-out {
  to { opacity: 0; }
}

.cb-ql-panel {
  background: var(--bg-window);
  border: 2px solid rgb(var(--c-accent));
  box-shadow: 0 24px 64px rgb(0 0 0 / 0.25), 8px 8px 0 rgb(var(--c-accent) / 0.18);
  width: min(720px, 80vw);
  max-height: 78vh;
  display: flex;
  flex-direction: column;
  font-family: 'VT323', monospace;
  color: rgb(var(--c-fg));
  animation: cb-ql-pop 140ms ease-out;
}

@keyframes cb-ql-pop {
  from { transform: scale(0.96); opacity: 0; }
  to   { transform: scale(1);    opacity: 1; }
}

.cb-ql-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-bottom: 1px solid rgb(var(--c-accent) / 0.4);
  background: rgb(var(--c-accent) / 0.08);
  flex-shrink: 0;
}
/* Structural rules come from .cb-glyph in base.css — only size vars
   are tuned here (full-bleed 28px icon, larger overlay at -3px). */
.cb-ql-glyph {
  --cb-glyph-icon: 28px;
  --cb-glyph-overlay: 14px;
  --cb-glyph-overlay-offset: -3px;
  --cb-glyph-accent: 1;
}
.cb-ql-title-wrap {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.cb-ql-title {
  font-size: 18px;
  line-height: 1.1;
  color: rgb(var(--c-fg));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cb-ql-sub {
  font-size: 13px;
  line-height: 1.1;
  color: rgb(var(--c-fg) / 0.6);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cb-ql-body {
  padding: 14px;
  overflow: auto;
  flex: 1;
  min-height: 120px;
  font-size: 16px;
}

.cb-ql-loading {
  text-align: center;
  color: rgb(var(--c-fg) / 0.4);
  padding: 32px;
  font-size: 24px;
}
.cb-ql-error {
  padding: 12px;
  color: rgb(160 60 60);
}
.cb-ql-empty {
  text-align: center;
  color: rgb(var(--c-fg) / 0.5);
  padding: 32px;
  font-style: italic;
}

/* Doc preview: monospaced wrap-pre, fixed height with scroll. */
.cb-ql-doc-wrap, .cb-ql-image-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.cb-ql-size {
  align-self: flex-end;
  font-size: 13px;
  color: rgb(var(--c-fg) / 0.55);
  font-family: 'Geist Mono', 'VT323', monospace;
}
.cb-ql-doc {
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.4;
  color: rgb(var(--c-fg) / 0.9);
  max-height: 60vh;
}

/* Image preview: centered, pixelated, capped at the panel's content box. */
.cb-ql-image {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 200px;
}
.cb-ql-image img {
  max-width: 100%;
  max-height: 60vh;
  image-rendering: pixelated;
  background:
    linear-gradient(45deg, rgb(var(--c-accent) / 0.06) 25%, transparent 25%) 0 0 / 16px 16px,
    linear-gradient(-45deg, rgb(var(--c-accent) / 0.06) 25%, transparent 25%) 0 8px / 16px 16px,
    linear-gradient(45deg, transparent 75%, rgb(var(--c-accent) / 0.06) 75%) 8px -8px / 16px 16px,
    linear-gradient(-45deg, transparent 75%, rgb(var(--c-accent) / 0.06) 75%) 8px 0 / 16px 16px;
}

/* Page preview: full-bleed iframe inside the body. .md gets plain text. */
.cb-ql-page { width: 100%; height: 60vh; display: flex; }
.cb-ql-frame {
  width: 100%;
  height: 100%;
  border: 1px solid rgb(var(--c-accent) / 0.3);
  background: white;
}
.cb-ql-md {
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.45;
  font-family: 'Geist Mono', 'VT323', monospace;
  font-size: 14px;
  color: rgb(var(--c-fg) / 0.92);
  max-height: 60vh;
  overflow: auto;
  width: 100%;
}

/* Folder preview: just an item count, centered. */
.cb-ql-folder {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
}
.cb-ql-folder-count {
  font-size: 24px;
  color: rgb(var(--c-fg) / 0.8);
}

/* "No preview" — shown for any entry without a real preview renderer
   (music, apps, wallpapers, savers, broken aliases, unknown types).
   The header already carries name + icon + subtitle, so the body just
   needs a single muted line. */
.cb-ql-no-preview {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
  color: rgb(var(--c-fg) / 0.45);
  font-size: 18px;
  font-style: italic;
}
`);

let currentPanel = null;
let currentEntry = null;
let keyOff = null;

export function isQuickLookOpen() {
  return !!currentPanel;
}

export function closeQuickLook() {
  if (!currentPanel) return;
  const p = currentPanel;
  currentPanel = null;
  currentEntry = null;
  keyOff?.();
  keyOff = null;
  p.classList.add("closing");
  setTimeout(() => p.remove(), 120);
}

// Open (or repaint) Quick Look for `entry`. Re-uses the existing panel
// when one is up — the body is rebuilt against the new entry without
// re-running the open animation, which keeps arrow-key flipping snappy.
export async function openQuickLook(entry) {
  if (!entry) return;
  currentEntry = entry;
  if (!currentPanel) {
    currentPanel = buildShell();
    document.body.appendChild(currentPanel);
    keyOff = pushHandler("quick-look", (e) => {
      if (e.key === "Escape" || e.key === " " || e.code === "Space") {
        closeQuickLook();
        return true;
      }
      return false;
    });
  }
  paintHeader(currentPanel, entry);
  const body = currentPanel.querySelector(".cb-ql-body");
  while (body.firstChild) body.removeChild(body.firstChild);
  // Show a loading shim while async readers run. Capture the entry we
  // started for — if another openQuickLook() runs before this one's
  // reader resolves, the later call wins and we discard our paint.
  const startedFor = entry;
  const placeholder = document.createElement("div");
  placeholder.className = "cb-ql-loading";
  placeholder.textContent = "…";
  body.appendChild(placeholder);
  try {
    const node = await renderForEntry(entry);
    if (currentEntry !== startedFor) return;
    while (body.firstChild) body.removeChild(body.firstChild);
    body.appendChild(node);
  } catch (err) {
    if (currentEntry !== startedFor) return;
    while (body.firstChild) body.removeChild(body.firstChild);
    const errEl = document.createElement("div");
    errEl.className = "cb-ql-error";
    errEl.textContent = "Preview unavailable: " + (err?.message || err);
    body.appendChild(errEl);
  }
}

export function toggleQuickLook(entry) {
  if (
    currentPanel &&
    entry &&
    currentEntry &&
    (entry.id ? entry.id === currentEntry.id : entry.path === currentEntry.path)
  ) {
    closeQuickLook();
    return;
  }
  openQuickLook(entry);
}

// ── Shell ────────────────────────────────────────────────────────────

function buildShell() {
  const backdrop = document.createElement("div");
  backdrop.className = "cb-ql-backdrop";
  backdrop.addEventListener("pointerdown", (e) => {
    if (e.target === backdrop) closeQuickLook();
  });

  const panel = document.createElement("div");
  panel.className = "cb-ql-panel";
  backdrop.appendChild(panel);

  const head = document.createElement("div");
  head.className = "cb-ql-head";
  panel.appendChild(head);

  const glyph = document.createElement("div");
  glyph.className = "cb-glyph cb-ql-glyph";
  head.appendChild(glyph);

  const titleWrap = document.createElement("div");
  titleWrap.className = "cb-ql-title-wrap";
  const title = document.createElement("div");
  title.className = "cb-ql-title";
  const sub = document.createElement("div");
  sub.className = "cb-ql-sub";
  titleWrap.appendChild(title);
  titleWrap.appendChild(sub);
  head.appendChild(titleWrap);

  const body = document.createElement("div");
  body.className = "cb-ql-body";
  panel.appendChild(body);

  return backdrop;
}

function paintHeader(panel, entry) {
  const title = panel.querySelector(".cb-ql-title");
  const sub = panel.querySelector(".cb-ql-sub");
  const glyph = panel.querySelector(".cb-ql-glyph");
  while (glyph.firstChild) glyph.removeChild(glyph.firstChild);
  if (!paintGlyph(glyph, glyphForEntry(entry))) {
    // Last-resort generic icon
    paintGlyph(glyph, "px-file");
  }
  title.textContent = entry.label || entry.name || "";
  sub.textContent = subtitleFor(entry);
}

function subtitleFor(entry) {
  if (!entry) return "";
  if (entry.type === "folder") return entry.path || "Folder";
  if (entry.type === "alias") return "Alias → " + (entry.target || "?");
  if (entry.type === "shortcut") return "Shortcut → " + (entry.target || "?");
  if (entry.type === "music")
    return [entry.artist, formatDuration(entry.duration)].filter(Boolean).join(" · ");
  if (entry.type === "app" || entry.type === "game") return "Application";
  if (entry.type === "wallpaper") return "Wallpaper";
  if (entry.type === "saver") return "Screen Saver";
  if (entry.type === "webpage") return "Webpage";
  if (entry.type === "page") return "Page";
  if (entry.type === "image") return "Image";
  return entry.type || "";
}

function formatDuration(ms) {
  if (!ms || !Number.isFinite(ms)) return "";
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  const sec = String(s % 60).padStart(2, "0");
  return `${m}:${sec}`;
}

// Byte size of a record body. Notes documents store text (1 byte per
// char for ASCII; we approximate with UTF-8 byte length). Paint stores
// a data URL, where the post-comma base64 payload's byte length is
// 0.75 × the base64 string length — that's the actual decoded image
// size, not the data-URL string length, which is what the user expects
// to see for "file size".
function byteSize(body) {
  if (typeof body !== "string") return 0;
  if (body.startsWith("data:")) {
    const comma = body.indexOf(",");
    if (comma >= 0) {
      const data = body.slice(comma + 1);
      // base64 → bytes (approx; trailing '=' padding subtracts up to 2)
      const pad = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
      return Math.max(0, Math.floor((data.length * 3) / 4) - pad);
    }
  }
  // UTF-8 byte length without instantiating a Blob.
  return new TextEncoder().encode(body).length;
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

// ── Per-type renderers ───────────────────────────────────────────────

async function renderForEntry(entry) {
  switch (entry.type) {
    case "page":
      return renderDoc(entry);
    case "image":
      return renderImage(entry);
    case "webpage":
      return renderPage(entry);
    case "folder":
      return renderFolder(entry);
    case "alias":
      return renderAlias(entry);
    default:
      return renderNoPreview();
  }
}

function renderNoPreview() {
  const el = document.createElement("div");
  el.className = "cb-ql-no-preview";
  el.textContent = "No preview";
  return el;
}

async function renderDoc(entry) {
  const rec = entry.id ? await readById(entry.id).catch(() => null) : null;
  const body = rec?.body || "";
  const wrap = document.createElement("div");
  wrap.className = "cb-ql-doc-wrap";
  const meta = document.createElement("div");
  meta.className = "cb-ql-size";
  meta.textContent = formatSize(byteSize(body));
  wrap.appendChild(meta);
  const box = document.createElement("div");
  box.className = "cb-ql-doc";
  if (!body.trim()) {
    box.classList.add("cb-ql-empty");
    box.textContent = "(empty document)";
  } else {
    // Plain-text preview. Notes is a textarea app — no rich content —
    // so textContent + pre-wrap matches what the user sees inside the
    // editor.
    box.textContent = body;
  }
  wrap.appendChild(box);
  return wrap;
}

async function renderImage(entry) {
  const rec = entry.id ? await readById(entry.id).catch(() => null) : null;
  const body = rec?.body || "";
  const wrap = document.createElement("div");
  wrap.className = "cb-ql-image-wrap";
  if (!body) {
    const empty = document.createElement("div");
    empty.className = "cb-ql-empty";
    empty.textContent = "(no image data)";
    wrap.appendChild(empty);
    return wrap;
  }
  const meta = document.createElement("div");
  meta.className = "cb-ql-size";
  meta.textContent = formatSize(byteSize(body));
  wrap.appendChild(meta);
  const box = document.createElement("div");
  box.className = "cb-ql-image";
  const img = document.createElement("img");
  img.src = body;
  img.alt = "";
  box.appendChild(img);
  wrap.appendChild(box);
  return wrap;
}

async function renderPage(entry) {
  const wrap = document.createElement("div");
  wrap.className = "cb-ql-page";
  if (!entry.file) {
    wrap.textContent = "(no source)";
    return wrap;
  }
  // .md pages get fetched + rendered as readable text; .html pages
  // load straight into a sandboxed iframe. We deliberately don't try
  // to share the Browser app's full markdown pipeline — Quick Look is
  // a glimpse, not a full render.
  if (/\.md$/i.test(entry.file)) {
    try {
      const res = await fetch(entry.file);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const text = await res.text();
      const pre = document.createElement("div");
      pre.className = "cb-ql-md";
      pre.textContent = text;
      wrap.appendChild(pre);
    } catch (err) {
      wrap.textContent = "Cannot load: " + err.message;
    }
  } else {
    const frame = document.createElement("iframe");
    frame.className = "cb-ql-frame";
    frame.setAttribute("sandbox", "allow-same-origin");
    frame.src = entry.file;
    wrap.appendChild(frame);
  }
  return wrap;
}

async function renderFolder(entry) {
  const wrap = document.createElement("div");
  wrap.className = "cb-ql-folder";
  let entries = [];
  try {
    entries = await vfsList(entry.path);
  } catch (err) {
    wrap.textContent = "Cannot list " + entry.path + ": " + err.message;
    return wrap;
  }
  const count = document.createElement("div");
  count.className = "cb-ql-folder-count";
  count.textContent = entries.length + " item" + (entries.length === 1 ? "" : "s");
  wrap.appendChild(count);
  return wrap;
}

// Aliases: re-dispatch into the resolved entry so the user sees what
// the alias actually points at (a doc → doc preview, a folder → item
// count, etc.). A broken alias just reports "No preview".
async function renderAlias(entry) {
  let resolved = null;
  try {
    resolved = await resolveAlias(entry.path);
  } catch {
    /* broken */
  }
  if (!resolved) return renderNoPreview();
  return renderForEntry(resolved);
}
