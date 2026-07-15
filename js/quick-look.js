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
// fetch() for pages, vfsList for folders). Generic `file` entries are
// identified by content with libmagic (type-detect.js) — text and raster
// images preview inline, everything else shows the real `file`-style
// description card. Types with nothing to show fall back to "No preview".

import { readById, readBlob, readURL, list as vfsList, resolveAlias } from "./vfs/index.js";
import { paintGlyph, glyphForEntry, upgradeGlyphWhenDetected } from "./icon-glyph.js";
import { detectEntry } from "./type-detect.js";
import { pushHandler } from "./keyboard.js";
import { SCROLLBAR_CSS } from "./base-sheet.js";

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
  // Generic files upgrade to their libmagic-detected family icon (cached,
  // so this resolves instantly when the body renderer already detected).
  upgradeGlyphWhenDetected(glyph, entry);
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
    case "file":
      return renderDetected(entry);
    default:
      return renderNoPreview();
  }
}

// Generic `file` records carry no preview-able type of their own — identify
// the real content with libmagic (type-detect.js) and preview what we can:
// raster images inline, text-ish content as a doc, everything else as a
// metadata card with the real `file`-style description. Detection works on
// any backing, including read-only mounts.
async function renderDetected(entry) {
  const det = await detectEntry(entry).catch(() => null);
  if (!det) return renderNoPreview();
  if (det.kind === "image" && det.mime !== "image/svg+xml") return renderDetectedImage(entry, det);
  if (det.mime.startsWith("text/") || det.mime === "application/json") {
    return renderDetectedText(entry, det);
  }
  return renderDetectionCard(entry, det);
}

// Meta line above a detected preview: the libmagic description + size.
function detectionMeta(entry, det) {
  const meta = document.createElement("div");
  meta.className = "cb-ql-size";
  meta.textContent = [det.description, entry.size ? formatSize(entry.size) : ""]
    .filter(Boolean)
    .join(" · ");
  return meta;
}

async function renderDetectedImage(entry, det) {
  const wrap = document.createElement("div");
  wrap.className = "cb-ql-image-wrap";
  wrap.appendChild(detectionMeta(entry, det));
  const box = document.createElement("div");
  box.className = "cb-ql-image";
  const img = document.createElement("img");
  img.src = await readURL(entry.path);
  img.alt = "";
  box.appendChild(img);
  wrap.appendChild(box);
  return wrap;
}

const TEXT_PREVIEW_BYTES = 64 * 1024;

async function renderDetectedText(entry, det) {
  const blob = await readBlob(entry.path);
  const text = await blob.slice(0, TEXT_PREVIEW_BYTES).text();
  const wrap = document.createElement("div");
  wrap.className = "cb-ql-doc-wrap";
  wrap.appendChild(detectionMeta(entry, det));
  const box = document.createElement("div");
  box.className = "cb-ql-doc";
  box.textContent = blob.size > TEXT_PREVIEW_BYTES ? text + "\n…" : text;
  wrap.appendChild(box);
  return wrap;
}

// No inline preview for this content — show what libmagic learned instead of
// a bare "No preview": the human description plus the mime + size line.
function renderDetectionCard(entry, det) {
  const wrap = document.createElement("div");
  wrap.className = "cb-ql-detect";
  if (det.icon) {
    const glyph = document.createElement("div");
    glyph.className = "cb-glyph cb-ql-detect-glyph";
    paintGlyph(glyph, det.icon);
    wrap.appendChild(glyph);
  }
  const desc = document.createElement("div");
  desc.className = "cb-ql-detect-desc";
  desc.textContent = det.description;
  wrap.appendChild(desc);
  const meta = document.createElement("div");
  meta.className = "cb-ql-detect-meta";
  meta.textContent = [det.mime, entry.size ? formatSize(entry.size) : ""]
    .filter(Boolean)
    .join(" · ");
  wrap.appendChild(meta);
  return wrap;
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

// Inject the token stylesheet + custom-scrollbar rules into a glimpsed .html
// page's <head> so it renders with the desktop scrollbar. tokens.css needs a
// relative href resolved against the page (the srcdoc iframe has no
// <base>), same as wrapMarkdownHtml; the scrollbar rules are embedded
// inline instead of linked — css/scrollbar.css no longer exists as a
// fetchable file (js/base-sheet.js's SCROLLBAR_CSS is the sole surviving
// copy, shared with wrapMarkdownHtml/surf's messageDoc).
function injectQuickLookChrome(html) {
  const inject =
    '<link rel="stylesheet" href="css/tokens.css">' + `<style>${SCROLLBAR_CSS}</style>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + inject);
  if (/<html[^>]*>/i.test(html))
    return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${inject}</head>`);
  return `<head>${inject}</head>${html}`;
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
    // Render into srcdoc (not src=) so we can inject the shared token +
    // scrollbar stylesheets — the glimpsed page then gets the desktop's custom
    // scrollbar instead of the native browser one. Falls back to a direct
    // src= load if the fetch fails.
    try {
      const res = await fetch(entry.file);
      if (!res.ok) throw new Error("HTTP " + res.status);
      frame.srcdoc = injectQuickLookChrome(await res.text());
    } catch {
      frame.src = entry.file;
    }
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
