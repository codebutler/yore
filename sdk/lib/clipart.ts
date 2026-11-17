// Clipart — picker dialog for inserting bundled SVG clipart. Shared
// across Page (Write), Sheet, and Slide. The bundle lives under
// /img/clipart/ and is indexed by manifest.json. Inserted clipart is
// base64-encoded into a data: URL so the saved record is
// self-contained (survives bundle changes, p2p shares cleanly).
//
// The starter bundle is hand-drawn — see img/clipart/CREDITS.md for
// the openclipart.org curation flow. The picker doesn't care where
// the SVGs come from; it just reads manifest.json.

import { type DialogParent } from "../system/dialog.ts";
import { customDialog } from "../system/dialog.ts";
import {
  Box,
  Button,
  Image,
  SearchField,
  accentColor as accent,
  inputColor as bgInput,
  foregroundColor as fg,
  viewportWidth,
  Style,
  Text,
} from "../gui/toolkit.ts";
import { computed, signal } from "../std/signal.ts";

// Document-relative (no leading slash) so the bundle resolves correctly when
// the app is served under a subpath, not just at the origin root. Files are
// fetched relative to this module, which is the same place in a browser and
// a file URL a native desktop's fetch reads too (it has no document to be
// relative to).
const MANIFEST_URL = new URL("../../img/clipart/manifest.json", import.meta.url);
const BUNDLE_BASE = "img/clipart/";
const bundleFile = (file: string) => new URL(`../../${BUNDLE_BASE}${file}`, import.meta.url);

interface ClipartItem {
  id: string;
  file: string;
  title: string;
  tags?: string[];
}
interface ClipartManifest {
  version: number;
  items: ClipartItem[];
}

let manifestPromise: Promise<ClipartManifest> | null = null;
function loadManifest(): Promise<ClipartManifest> {
  if (manifestPromise) return manifestPromise;
  const loading = fetch(MANIFEST_URL)
    .then((r) => {
      if (!r.ok) throw new Error("manifest fetch failed: " + String(r.status));
      return r.json() as Promise<ClipartManifest>;
    })
    .catch((err: unknown) => {
      manifestPromise = null;
      throw err;
    });
  manifestPromise = loading;
  return loading;
}

// Fetch an SVG file from the bundle and encode as a data: URL the
// caller can drop into an <img src>. base64(unicode) needs the
// TextEncoder dance so multibyte characters survive.
async function svgToDataUrl(file: string) {
  const r = await fetch(bundleFile(file));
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
// `parent` is the document window the insert was requested from, so the
// picker opens as a sheet on it; a caller with no window passes nothing and
// gets the centered screen modal.
export async function openClipartPicker(parent: DialogParent = null) {
  let manifest: ClipartManifest;
  try {
    manifest = await loadManifest();
  } catch (err) {
    console.error("[clipart] manifest load failed:", err);
    return null;
  }

  const label = new Text("Search")
    .style("caption")
    .codeFont()
    .size(12)
    .uppercase()
    .letterSpacing(0.04)
    .foreground(fg(0.6));
  // The toolkit's search box: its × clear button is the same widget on every
  // renderer, where a `type="search"` field showed Chromium's own.
  const input = new SearchField({ placeholder: "cat, heart, gear…" })
    .flexNone()
    .h(28)
    .padY(0)
    .padX(8)
    .size(14)
    .border(accent(0.35))
    .background(bgInput());
  const grid = new Box()
    .flow("grid")
    .gridColumns(6)
    .gap(4)
    .background(accent(0.15))
    .border(accent(0.4))
    .p(4)
    .scrollY()
    .minH(80)
    .maxH(360);
  const empty = new Text()
    .text("No matches.")
    .codeFont()
    .size(12)
    .foreground(fg(0.6))
    .align("center")
    .p(12)
    .hidden(true);
  const wrap = new Box()
    .flexCol()
    .gap(8)
    .w(viewportWidth(92))
    .maxW(528)
    .boxBorder()
    .children([label, input, grid, empty]);

  const selectedId = signal<string | null>(null);
  let acceptDialog = () => {};
  const visibleTileIds = new Set<string>();

  function buildTile(item: { id: string; title: string; file: string }) {
    const img = new Image(BUNDLE_BASE + item.file, item.title)
      .fill()
      .fit("contain")
      .noPointer()
      .noDrag();
    const tile = new Button()
      .minW(0)
      .aspectRatio(1)
      .p(4)
      .background(bgInput())
      .border(accent(0.35))
      .flexRow()
      .justify("center")
      .clip()
      .tooltip(item.title)
      .child(img)
      .hover(new Style().background(accent(0.08)).border(accent(0.6)))
      .bindSelected(computed(() => selectedId.get() === item.id))
      .selectedStyle(new Style().background(accent(0.18)).border(accent()))
      .onClick(() => {
        selectTile(item.id);
      })
      .onDoubleClick(() => {
        selectTile(item.id);
        acceptDialog();
      });
    visibleTileIds.add(item.id);
    return tile;
  }

  function selectTile(id: string) {
    selectedId.set(id);
  }

  function refresh(q: string) {
    const visible = manifest.items.filter((item) => matches(item, q));
    visibleTileIds.clear();
    for (const child of grid.childNodes.slice()) child.dispose();
    grid.replaceChildren(visible.map(buildTile));
    empty.hidden(visible.length > 0);
    const selected = selectedId.get();
    if (selected && !visibleTileIds.has(selected)) {
      selectedId.set(null);
    }
  }

  input.onInput(refresh);
  refresh(input.getValue());

  const dialog = customDialog({ parent, title: "Insert Clipart", body: wrap });
  acceptDialog = () => {
    dialog.accept();
  };
  const ok = await dialog.result();
  const selected = selectedId.get();
  if (!ok || !selected) return null;

  const item = manifest.items.find((i) => i.id === selected);
  if (!item) return null;
  try {
    const dataUrl = await svgToDataUrl(item.file);
    return { dataUrl, title: item.title, id: item.id };
  } catch (err) {
    console.error("[clipart] insert failed:", err);
    return null;
  }
}
