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
import {
  Box,
  Button,
  FieldLabel,
  Grid,
  Img,
  Input,
  Label,
  computed,
  signal,
} from "../sdk/gui/toolkit.ts";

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
  let manifest: ClipartManifest;
  try {
    manifest = await loadManifest();
  } catch (err) {
    console.error("[clipart] manifest load failed:", err);
    return null;
  }

  const label = new FieldLabel("Search")
    .font("'Geist Mono', monospace")
    .size(12)
    .upper()
    .letterSpacing(0.04)
    .color("rgb(var(--c-fg) / 0.6)");
  const input = new Input()
    .type("search")
    .placeholder("cat, heart, gear…")
    .flexNone()
    .h("auto")
    .padY(6)
    .padX(8)
    .size(14)
    .font("inherit")
    .border("rgb(var(--c-accent) / 0.35)")
    .bg("var(--bg-input)")
    .color("rgb(var(--c-fg))");
  const grid = new Grid()
    .gridCols("repeat(6, 1fr)")
    .gap(4)
    .bg("rgb(var(--c-accent) / 0.15)")
    .border("rgb(var(--c-accent) / 0.4)")
    .p(4)
    .scrollY()
    .minH(80)
    .maxH(360);
  const empty = new Label()
    .text("No matches.")
    .font("'Geist Mono', monospace")
    .size(12)
    .color("rgb(var(--c-fg) / 0.6)")
    .align("center")
    .p(12)
    .setHidden(true);
  const wrap = new Box()
    .flexCol()
    .gap(8)
    .w("calc(min(560px, 92vw) - 32px)")
    .boxBorder()
    .children([label, input, grid, empty]);

  const selectedId = signal<string | null>(null);
  let acceptDialog = () => {};
  const visibleTileIds = new Set<string>();

  function buildTile(item: { id: string; title: string; file: string }) {
    const img = new Img()
      .src(BUNDLE_BASE + item.file)
      .alt(item.title)
      .fill()
      .objectFit("contain")
      .noPointer()
      .noDrag();
    const tile = new Button()
      .type("button")
      .minW(0)
      .aspectRatio(1)
      .p(4)
      .bg("var(--bg-input)")
      .border("rgb(var(--c-accent) / 0.35)")
      .flexRow()
      .justify("center")
      .clip()
      .tooltip(item.title)
      .child(img)
      .hover((button) =>
        button.bg("rgb(var(--c-accent) / 0.08)").border("rgb(var(--c-accent) / 0.6)"),
      )
      .selected(
        computed(() => selectedId.get() === item.id),
        (button) => button.bg("rgb(var(--c-accent) / 0.18)").border("rgb(var(--c-accent))", 2).p(3),
      )
      .onClick(() => selectTile(item.id))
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
    grid.replaceChildren(...visible.map(buildTile));
    empty.setHidden(visible.length > 0);
    const selected = selectedId.get();
    if (selected && !visibleTileIds.has(selected)) {
      selectedId.set(null);
    }
  }

  input.onInput(refresh);
  refresh(input.getValue());

  const dialog = customDialog({ title: "Insert Clipart", body: wrap });
  acceptDialog = dialog.primary.accept;
  const ok = await dialog;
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
