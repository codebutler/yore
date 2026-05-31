// Clipart — picker dialog for inserting bundled SVG clipart. Shared
// across Page (Write), Sheet, and Slide. The bundle lives under
// /img/clipart/ and is indexed by manifest.json. Inserted clipart is
// base64-encoded into a data: URL so the saved record is
// self-contained (survives bundle changes, p2p shares cleanly).
//
// The starter bundle is hand-drawn — see img/clipart/CREDITS.md for
// the openclipart.org curation flow. The picker doesn't care where
// the SVGs come from; it just reads manifest.json.

import { customDialog } from "./dialog.js";
import { injectGlobalCss } from "./lib/pc-ui-dom/inject-global.js";

// Clipart-picker chrome — sizes the host cb-dialog wider (light-DOM rule via
// `.cb-dialog:has(.cp-picker)`) and styles the grid + tile body, which lives
// inside the dialog's shadow root. Inject globally for the host-window rule
// and ALSO adopt a constructable copy into the dialog shadow via `styles`.
// Selectors unchanged from the former css/clipart.css.
const CLIPART_CSS = `
.cb-dialog:has(.cp-picker) {
  max-width: min(560px, 92vw);
  width: min(560px, 92vw);
}
.cp-picker {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  box-sizing: border-box;
}
.cp-picker .cp-label {
  font-family: 'Geist Mono', monospace;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: rgb(var(--c-fg) / 0.6);
}
.cp-picker .cp-search {
  padding: 6px 8px;
  font-size: 14px;
  font-family: inherit;
  border: 1px solid rgb(var(--c-accent) / 0.35);
  background: var(--bg-input);
  color: rgb(var(--c-fg));
}
.cp-picker .cp-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 4px;
  background: rgb(var(--c-accent) / 0.15);
  border: 1px solid rgb(var(--c-accent) / 0.4);
  padding: 4px;
  min-height: 80px;
  max-height: 360px;
  overflow-y: auto;
}
.cp-picker .cp-tile {
  aspect-ratio: 1 / 1;
  padding: 4px;
  background: var(--bg-input);
  border: 1px solid rgb(var(--c-accent) / 0.35);
  cursor: var(--cursor-pointer);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.cp-picker .cp-tile:hover {
  background: rgb(var(--c-accent) / 0.08);
  border-color: rgb(var(--c-accent) / 0.6);
}
.cp-picker .cp-tile[data-active="true"] {
  background: rgb(var(--c-accent) / 0.18);
  border: 2px solid rgb(var(--c-accent));
  padding: 3px;
}
.cp-picker .cp-tile img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
}
.cp-picker .cp-empty {
  font-family: 'Geist Mono', monospace;
  font-size: 12px;
  color: rgb(var(--c-fg) / 0.6);
  text-align: center;
  padding: 12px;
}
`;

injectGlobalCss(CLIPART_CSS);

let _clipartShadowSheet = null;
function clipartShadowSheet() {
  if (_clipartShadowSheet) return _clipartShadowSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(CLIPART_CSS);
  } catch {
    sheet.replace(CLIPART_CSS).catch(() => {});
  }
  _clipartShadowSheet = sheet;
  return _clipartShadowSheet;
}

// Document-relative (no leading slash) so the bundle resolves correctly when
// the app is served under a subpath, not just at the origin root.
const MANIFEST_URL = "img/clipart/manifest.json";
const BUNDLE_BASE = "img/clipart/";

let manifestPromise = null;
function loadManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch(MANIFEST_URL)
      .then((r) => {
        if (!r.ok) throw new Error("manifest fetch failed: " + r.status);
        return r.json();
      })
      .catch((err) => {
        manifestPromise = null;
        throw err;
      });
  }
  return manifestPromise;
}

// Fetch an SVG file from the bundle and encode as a data: URL the
// caller can drop into an <img src>. base64(unicode) needs the
// TextEncoder dance so multibyte characters survive.
async function svgToDataUrl(file) {
  const r = await fetch(BUNDLE_BASE + file);
  if (!r.ok) throw new Error("clipart fetch failed: " + file);
  const text = await r.text();
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return "data:image/svg+xml;base64," + btoa(bin);
}

function matches(item, q) {
  if (!q) return true;
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  if (item.title.toLowerCase().includes(needle)) return true;
  for (const tag of item.tags || []) {
    if (tag.toLowerCase().includes(needle)) return true;
  }
  return false;
}

// Resolves to { dataUrl, title, id } on insert, or null on cancel.
export async function openClipartPicker() {
  let manifest;
  try {
    manifest = await loadManifest();
  } catch (err) {
    console.error("[clipart] manifest load failed:", err);
    return null;
  }

  const wrap = document.createElement("div");
  wrap.className = "cp-picker";

  const label = document.createElement("label");
  label.className = "cp-label";
  label.textContent = "Search";
  wrap.appendChild(label);

  const input = document.createElement("input");
  input.className = "cp-search";
  input.type = "search";
  input.placeholder = "cat, heart, gear…";
  wrap.appendChild(input);

  const grid = document.createElement("div");
  grid.className = "cp-grid";
  wrap.appendChild(grid);

  const empty = document.createElement("div");
  empty.className = "cp-empty";
  empty.textContent = "No matches.";
  empty.hidden = true;
  wrap.appendChild(empty);

  let selectedId = null;

  function buildTile(item) {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = "cp-tile";
    tile.dataset.id = item.id;
    tile.title = item.title;
    const img = document.createElement("img");
    img.src = BUNDLE_BASE + item.file;
    img.alt = item.title;
    img.draggable = false;
    tile.appendChild(img);
    tile.addEventListener("click", () => selectTile(item.id));
    tile.addEventListener("dblclick", () => {
      selectTile(item.id);
      /** @type {HTMLElement | null} */ (
        document.querySelector(".cb-dialog .cb-dialog-btn.primary")
      )?.click();
    });
    return tile;
  }

  function selectTile(id) {
    selectedId = id;
    for (const el of grid.querySelectorAll(".cp-tile")) {
      const t = /** @type {HTMLElement} */ (el);
      t.dataset.active = String(t.dataset.id === id);
    }
  }

  function refresh() {
    const q = input.value;
    while (grid.firstChild) grid.removeChild(grid.firstChild);
    let n = 0;
    for (const item of manifest.items) {
      if (!matches(item, q)) continue;
      grid.appendChild(buildTile(item));
      n++;
    }
    empty.hidden = n > 0;
    if (selectedId && !grid.querySelector(`.cp-tile[data-id="${CSS.escape(selectedId)}"]`)) {
      selectedId = null;
    } else if (selectedId) {
      selectTile(selectedId);
    }
  }

  input.addEventListener("input", refresh);
  refresh();

  const ok = await customDialog({
    title: "Insert Clipart",
    body: wrap,
    styles: clipartShadowSheet() ? [clipartShadowSheet()] : undefined,
  });
  if (!ok || !selectedId) return null;

  const item = manifest.items.find((i) => i.id === selectedId);
  if (!item) return null;
  try {
    const dataUrl = await svgToDataUrl(item.file);
    return { dataUrl, title: item.title, id: item.id };
  } catch (err) {
    console.error("[clipart] insert failed:", err);
    return null;
  }
}
