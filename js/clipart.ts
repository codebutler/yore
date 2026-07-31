// Clipart — picker dialog for inserting bundled SVG clipart. Shared
// across Page (Write), Sheet, and Slide. The bundle lives under
// /img/clipart/ and is indexed by manifest.json. Inserted clipart is
// base64-encoded into a data: URL so the saved record is
// self-contained (survives bundle changes, p2p shares cleanly).
//
// The starter bundle is hand-drawn — see img/clipart/CREDITS.md for
// the openclipart.org curation flow. The picker doesn't care where
// the SVGs come from; it just reads manifest.json.

import { customDialog } from "./dialog.ts";
import { importCss } from "./css-import.ts";

const stylesPromise = importCss(import.meta.url, "../css/clipart.css").then(
  (sheet: CSSStyleSheet) => {
    document.adoptedStyleSheets.push(sheet);
  },
);

// Document-relative (no leading slash) so the bundle resolves correctly when
// the app is served under a subpath, not just at the origin root.
const MANIFEST_URL = "img/clipart/manifest.json";
const BUNDLE_BASE = "img/clipart/";

interface ClipartItem {
  id: string;
  file: string;
  title: string;
  tags: string[];
}
interface ClipartManifest {
  version: number;
  items: ClipartItem[];
}

let manifestPromise: Promise<ClipartManifest> | null = null;
function loadManifest(): Promise<ClipartManifest> {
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
async function svgToDataUrl(file: string) {
  const r = await fetch(BUNDLE_BASE + file);
  if (!r.ok) throw new Error("clipart fetch failed: " + file);
  const text = await r.text();
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return "data:image/svg+xml;base64," + btoa(bin);
}

function matches(item: ClipartItem, q: string) {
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
  await stylesPromise;
  let manifest: ClipartManifest;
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

  let selectedId: string | null = null;

  function buildTile(item: { id: string; title: string; file: string }) {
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
      (
        document.querySelector(".yore-dialog .yore-dialog-btn.primary") as HTMLElement | null
      )?.click();
    });
    return tile;
  }

  function selectTile(id: string) {
    selectedId = id;
    for (const el of grid.querySelectorAll(".cp-tile")) {
      const t = el as HTMLElement;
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

  const ok = await customDialog({ title: "Insert Clipart", body: wrap });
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
