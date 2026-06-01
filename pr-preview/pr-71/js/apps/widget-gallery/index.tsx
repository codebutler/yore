// Widget Gallery app — the v2 pixel-parity gallery surface (plan
// docs/superpowers/plans/2026-06-01-widget-pixel-parity.md, Stage 1
// "v2-gallery"). Renders the 51 KEPT visual manifest widgets
// (scripts/visual/widgets/manifest.mjs §WIDGETS — the re-based-to-v1 set; the 3
// hallucinated catalog entries app-bar / color-picker / date-picker are DROPPED
// and nothing here imports them) each in its own fixed-size [data-widget="<id>"]
// cell at the manifest `size`, with the manifest's corrected `sample` → the
// capture harness shoots each cell and diffs it against v1 at matched dimensions.
//
// HONESTY: a cell renders the REAL v2 widget ONLY when one is built and exported
// from `pc-ui`. A kept widget with no real v2 export yet renders the explicit
// `notBuilt(id)` "(not built)" placeholder at the manifest size — an empty v2
// cell is honest; a fabricated emotion mock of an unbuilt widget is not. (The
// real top-level Window widget self-registers with the WM, so it can't render
// inert inside a cell either → placeholder.) As each widget is extracted into
// js/lib/pc-ui/widgets/<id>.ts and exported, swap its placeholder for the real
// render in ./entries.ts + flip its row below from notBuilt(id) to E.<builder>.
//
// The id→(size, builder) table below MIRRORS the manifest's WIDGETS array (the
// app compartment can't import the build-side manifest.mjs — it imports only
// `pc-ui` + its own sibling files). Keep it in sync with manifest.mjs: same ids,
// same sizes.
//
// SINGLE WINDOW: all cells flow in one scrollable Window body. Each cell is laid
// out as a labelled tile (id caption above the sized capture box) for the human-
// readable gallery; the capture harness clips the inner [data-widget] box, so
// the caption never enters a shot.
//
// EMOTION-ONLY app code, runs in the SES compartment (imports only `pc-ui` +
// ./cell + ./entries). No DOM.
import { Window, VStack, Box, Text } from "pc-ui";
import type { ElementSpec, WidgetTree } from "pc-ui";
import { Cell } from "./cell.ts";
import type { CellSize } from "./cell.ts";
import * as E from "./entries.ts";
import { notBuilt } from "./entries.ts";

// One gallery row: { id, size, build }. MIRRORS scripts/visual/widgets/
// manifest.mjs §WIDGETS (same id + size). build() returns the v2 emotion render.
interface GalleryWidget {
  id: string;
  size: CellSize;
  build: () => ElementSpec;
}

const WIDGETS: GalleryWidget[] = [
  // ── Primitives ──
  { id: "input", size: { w: 220, h: 56 }, build: E.input },
  { id: "textarea", size: { w: 240, h: 90 }, build: E.textarea },
  { id: "checkbox", size: { w: 120, h: 56 }, build: E.checkbox },
  { id: "radio", size: { w: 120, h: 56 }, build: E.radio },
  { id: "range", size: { w: 220, h: 56 }, build: E.range },
  { id: "native-select", size: { w: 200, h: 56 }, build: E.nativeSelect },
  { id: "file-input", size: { w: 200, h: 56 }, build: E.fileInput },
  { id: "canvas", size: { w: 140, h: 100 }, build: E.canvas },
  { id: "image", size: { w: 80, h: 80 }, build: E.image },
  // ── Foundation ──
  { id: "label", size: { w: 200, h: 230 }, build: E.label },
  { id: "button", size: { w: 160, h: 320 }, build: E.button },
  { id: "icon", size: { w: 200, h: 48 }, build: E.icon },
  { id: "tooltip", size: { w: 180, h: 80 }, build: E.tooltip },
  // ── Form (text-field / slider / select / time-picker not built yet) ──
  { id: "text-field", size: { w: 220, h: 90 }, build: notBuilt("text-field") },
  { id: "slider", size: { w: 220, h: 56 }, build: notBuilt("slider") },
  { id: "select", size: { w: 200, h: 56 }, build: notBuilt("select") },
  { id: "time-picker", size: { w: 200, h: 80 }, build: notBuilt("time-picker") },
  { id: "autocomplete", size: { w: 220, h: 130 }, build: E.autocomplete },
  { id: "token-field", size: { w: 260, h: 70 }, build: E.tokenField },
  { id: "form-field", size: { w: 240, h: 100 }, build: E.formField },
  // ── Content (badge / banner / chip not built yet) ──
  { id: "identicon", size: { w: 80, h: 80 }, build: E.identicon },
  { id: "badge", size: { w: 160, h: 60 }, build: notBuilt("badge") },
  { id: "banner", size: { w: 260, h: 170 }, build: notBuilt("banner") },
  { id: "chip", size: { w: 240, h: 50 }, build: notBuilt("chip") },
  // ── Layout / chrome (card / expander / splitter / divider not built yet) ──
  { id: "card", size: { w: 240, h: 120 }, build: notBuilt("card") },
  { id: "expander", size: { w: 240, h: 110 }, build: notBuilt("expander") },
  { id: "splitter", size: { w: 240, h: 120 }, build: notBuilt("splitter") },
  { id: "divider", size: { w: 200, h: 80 }, build: notBuilt("divider") },
  { id: "sidebar", size: { w: 180, h: 200 }, build: E.sidebar },
  { id: "toolbar", size: { w: 260, h: 56 }, build: E.toolbar },
  { id: "statusbar", size: { w: 240, h: 40 }, build: E.statusbar },
  // ── Navigation / selection (tabs / menu / context-menu / popover not built yet) ──
  { id: "tabs", size: { w: 260, h: 48 }, build: notBuilt("tabs") },
  { id: "menu", size: { w: 200, h: 140 }, build: notBuilt("menu") },
  { id: "context-menu", size: { w: 200, h: 140 }, build: notBuilt("context-menu") },
  { id: "popover", size: { w: 220, h: 120 }, build: notBuilt("popover") },
  { id: "list-tile", size: { w: 260, h: 56 }, build: E.listTile },
  { id: "list-view", size: { w: 240, h: 140 }, build: E.listView },
  { id: "virtual-grid", size: { w: 240, h: 180 }, build: E.virtualGrid },
  { id: "tree", size: { w: 220, h: 130 }, build: E.tree },
  // ── Data (empty not built yet) ──
  { id: "table", size: { w: 300, h: 140 }, build: E.table },
  { id: "spreadsheet", size: { w: 280, h: 140 }, build: E.spreadsheet },
  { id: "empty", size: { w: 240, h: 80 }, build: notBuilt("empty") },
  { id: "progress", size: { w: 220, h: 110 }, build: E.progress },
  // ── Window / app root (the real Window widget self-registers with the WM, so
  // it can't render inert in a cell — placeholder rather than a chrome mock) ──
  { id: "window", size: { w: 280, h: 180 }, build: notBuilt("window") },
  { id: "document-window", size: { w: 280, h: 180 }, build: E.documentWindow },
  { id: "dialog", size: { w: 300, h: 160 }, build: E.dialog },
  // ── Media (img not built yet) ──
  { id: "img", size: { w: 100, h: 100 }, build: notBuilt("img") },
  // ── DOM-only (rich-text-editor / code-editor / webview not built yet) ──
  { id: "rich-text-editor", size: { w: 260, h: 130 }, build: notBuilt("rich-text-editor") },
  { id: "code-editor", size: { w: 260, h: 130 }, build: notBuilt("code-editor") },
  { id: "video", size: { w: 240, h: 160 }, build: E.video },
  { id: "webview", size: { w: 240, h: 160 }, build: notBuilt("webview") },
];

// The id list (exported for the bun parity test against manifest.mjs).
export const GALLERY_IDS: string[] = WIDGETS.map((w) => w.id);

// A labelled gallery tile: the id caption above its sized capture box. The
// caption is OUTSIDE the [data-widget] cell, so the harness clip never includes
// it. The cell itself sits in a hairline frame so an all-white widget still
// reads as a discrete box in the human gallery.
function Tile(w: GalleryWidget): ElementSpec {
  return VStack({
    gap: 4,
    children: [
      Text({
        style: { fontFamily: '"VT323", monospace', fontSize: "12px", color: "rgb(var(--c-fg) / 0.55)", letterSpacing: "0.04em" },
        children: w.id,
      }),
      Box({
        style: { display: "inline-block", border: "1px solid rgb(var(--c-fg) / 0.2)", width: "fit-content" },
        children: Cell(w.id, w.size, w.build()),
      }),
    ],
  });
}

export function App(): ElementSpec {
  const tiles: WidgetTree[] = WIDGETS.map((w) => Tile(w));
  return Window({
    title: "Widget Gallery",
    singleton: true,
    width: 720,
    height: 640,
    children: Box({
      style: {
        padding: "14px",
        display: "flex",
        flexWrap: "wrap",
        gap: "18px",
        alignItems: "flex-start",
      },
      children: tiles,
    }),
  });
}
