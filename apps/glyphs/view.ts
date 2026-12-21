// Glyphs view — the Character Map–style icon browser on the sdk/gui toolkit
// (no template.html, no style.css — the toolkit owns the DOM; this file is
// gate-checked DOM-free). Loads img/icons/manifest.json and renders a sidebar
// of sets, a filter box, a lazy grid of tiles, and a statusbar with details.
//
// Render strategy: monochrome sets paint via currentColor mask so they follow
// the theme; Yoremoji renders Unicode characters via fonts/Yoremoji.ttf; other
// color sets (cursors) render as <img>. Only tiles near the viewport exist.
// the 200 px window disposes it, so resources stay bounded to visible + buffer
// instead of accumulating all 2000+ icons. While the window is hidden the grid parks
// (visible list → empty), releasing every tile; reopening re-renders from
// state, so the user sees the same view they left.

import { Box } from "../../sdk/gui/box.ts";
import { Link } from "../../sdk/gui/link.ts";
import { Sidebar, type SidebarGroup } from "../../sdk/gui/sidebar.ts";
import { SplitView } from "../../sdk/gui/split-view.ts";
import { SearchField } from "../../sdk/gui/search-field.ts";
import { StatusBar } from "../../sdk/gui/status-bar.ts";
import { EmptyState } from "../../sdk/gui/empty-state.ts";
import { TileGrid } from "../../sdk/gui/tile-grid.ts";
import { Text } from "../../sdk/gui/text.ts";
import { Image } from "../../sdk/gui/image.ts";
import type { Window } from "../../sdk/gui/window.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import {
  accentColor as accent,
  transparentColor as transparent,
  type Widget,
} from "../../sdk/gui/widget.ts";
import { Style } from "../../sdk/gui/style.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { ToolbarItem } from "../../sdk/gui/toolbar-item.ts";
import { signal, computed, effect } from "../../sdk/std/signal.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import {
  ICONS_ROOT,
  ALL_SET_ID,
  SETS,
  SET_BY_ID,
  SIDEBAR_GROUPS,
  loadGlyphData,
  joinPairs,
  filterPairs,
  type IconSet,
  type GlyphData,
  type Pair,
} from "./store.ts";
import { untrack } from "../../sdk/std/signal.ts";
import { bindWidget } from "../../sdk/gui/reactive.ts";
import { propertyAt } from "../../sdk/std/record.ts";

function setById(id: string): IconSet {
  const set = SET_BY_ID[id];
  if (!set) throw new Error(`Unknown icon set: ${id}`);
  return set;
}

interface Selection {
  setId: string;
  file: string;
}

const TILE_SIZE = 32;
const TILE_SIZE_MOBILE = 44;
const TILE_GAP = 4;
const TILE_BACKGROUND = accent(0.03);
const TILE_BORDER = transparent();
const TILE_HOVER_STYLE = new Style().background(accent(0.14)).border(accent(0.5));
const TILE_SELECTED_STYLE = new Style().background(accent(0.28)).border(accent());

// Format every codepoint in an emoji grapheme as `U+xxxx` (ZWJ joiners and
// variation selectors included, so the full sequence is visible).
function codepointLabel(emoji: string): string {
  return Array.from(emoji)
    .map((c) => "U+" + (c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0"))
    .join(" ");
}

export interface GlyphsView {
  park(): void;
  unpark(): void;
  dispose(): void;
  /** The icon corpus has populated the reactive grid. HMR waits for this
   *  before replacing the previous worker's already populated view. */
  ready: Promise<void>;
}

function glyphsView(cx: ViewCx): { root: Window } & Omit<GlyphsView, "dispose"> {
  // ── state ──
  const data = signal<GlyphData | null>(null);
  const active = signal(ALL_SET_ID);
  const search = signal("");
  const selection = signal<Selection | null>(null);
  const parked = signal(false);

  // Load manifest + Yoremoji map + noun-project attribution (store);
  // everything renders reactively once `data` lands.
  const assets = environmentOf(cx.window).services.assets;
  const ready = loadGlyphData((path) => assets.read(path))
    .then((d) => {
      data.set(d);
    })
    .catch((error: unknown) => {
      // A missing or malformed corpus leaves an empty browser, but a cold
      // open and an HMR handoff can still finish mounting the window.
      console.warn("[glyphs] could not load icon corpus:", error);
    });

  // ── derived (the join/filter logic lives in the store) ──
  const pairs = computed<Pair[]>(() => joinPairs(data.get(), active.get()));
  const filtered = computed<Pair[]>(() =>
    filterPairs(pairs.get(), search.get(), data.get()?.yoremojiFileToEmoji),
  );
  // What the grid actually renders: nothing while parked (hidden window), so
  // every tile disposes and its mask/img resource is released.
  const visible = computed<Pair[]>(() => (parked.get() ? [] : filtered.get()));

  // The selection everyone reads: the raw pick, pruned against the current
  // filter. Derived, so a selection that falls out of the rendered set simply
  // IS null — no imperative cleanup step to remember.
  const activeSelection = computed<Selection | null>(() => {
    const sel = selection.get();
    if (!sel) return null;
    return filtered.get().some((p) => p.set.id === sel.setId && p.file === sel.file) ? sel : null;
  });

  function toggleSelect(p: Pair): void {
    const sel = activeSelection.get();
    const isSame = sel && sel.setId === p.set.id && sel.file === p.file;
    selection.set(isSame ? null : { setId: p.set.id, file: p.file });
    cx.window.activate();
  }

  // ── widgets ──
  // The raw field text lives in its own signal; `search` (what filtering
  // reads) trails it through the debounce below.
  const searchText = signal("");
  const searchBox = new SearchField({ placeholder: "Filter by name…" })
    .bindValue(searchText)
    .onInput((value) => {
      searchText.set(value);
    })
    .grow();
  // Debounce — rebuilding 2000+ tiles per keystroke makes typing feel like
  // quicksand; 120ms is the typeahead sweet spot.
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  effect(() => {
    const v = searchText.get();
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = null;
      search.set(v.trim().toLowerCase());
    }, 120);
  });

  // Sidebar rebuilds when the manifest lands (counts) — the signal keeps the
  // active row in sync both ways.
  const sidebarSlot = bindWidget(() => {
    const d = data.get();
    const manifest = d?.manifest ?? {};
    const allTotal = SETS.reduce((n, s) => n + (manifest[s.id]?.length || 0), 0);
    const groups: SidebarGroup[] = [];
    for (const g of SIDEBAR_GROUPS) {
      const items = g.items
        .map((it) => ({
          id: it.id,
          label: it.label,
          count: it.id === ALL_SET_ID ? allTotal : manifest[it.id]?.length || 0,
        }))
        .filter((it) => it.id === ALL_SET_ID || it.count > 0);
      if (items.length) groups.push({ header: g.header, items });
    }
    return new Sidebar(groups)
      .bindValue(active)
      .onChange((value) => {
        active.set(value);
      })
      .grow();
  });
  sidebarSlot.flexCol();

  // ── the grid ──
  // TileGrid owns scrolling and only realizes nearby tiles; the outer pane
  // also hosts the existing empty-state overlay.
  const scrollPane = new Box().grow().minH(0).flexCol().relative();

  // Track realized tiles so selection changes update only the previous and
  // current tile in O(1) instead of creating a computed + effect per tile,
  // and keep each tile's reusable DOM-free slot so TileGrid can rebind leaving
  // tiles in place during flings instead of disposing and rebuilding them.
  type TileMode = "mask" | "image" | "emoji";

  interface TileSlot {
    pair: Pair;
    key: string;
    glyph: Box;
    img: Image | null;
    emojiText: Text | null;
    url: string;
    emoji: string;
    mode: TileMode;
    tooltip: string;
    selected: boolean;
  }
  const tileSlots = new WeakMap<Widget, TileSlot>();
  const liveTiles = new Map<string, Widget>();
  let selectedKey: string | null = null;
  effect(() => {
    const sel = activeSelection.get();
    const nextKey = sel ? `${sel.setId}/${sel.file}` : null;
    if (nextKey === selectedKey) return;
    if (selectedKey !== null) {
      const prevTile = liveTiles.get(selectedKey);
      if (prevTile) {
        prevTile.selected(false);
        const prevSlot = tileSlots.get(prevTile);
        if (prevSlot) prevSlot.selected = false;
      }
    }
    selectedKey = nextKey;
    if (nextKey !== null) {
      const nextTile = liveTiles.get(nextKey);
      if (nextTile) {
        nextTile.selected(true);
        const nextSlot = tileSlots.get(nextTile);
        if (nextSlot) nextSlot.selected = true;
      }
    }
  });

  function tileTooltip(p: Pair, d: GlyphData | null): string {
    const stem = p.file.replace(/\.svg$/, "");
    return p.set.id === "yoremoji" ? d?.yoremojiFileToEmoji[p.file] || stem : stem;
  }

  function tileMode(set: IconSet): TileMode {
    if (set.id === "yoremoji") return "emoji";
    return set.mono ? "mask" : "image";
  }

  function makeEmojiText(emoji: string): Text {
    // Yoremoji's 16×16 sprites use a 1600/1400 em advance, so 21px fills the
    // 24×24 glyph box crisply via fonts/Yoremoji.ttf in both DOM and Skia.
    return new Text(emoji).style("inline").uiFont().size(21).lineHeight(1).letterSpacing(0);
  }

  function buildTile(p: Pair, tile: Widget): void {
    const d = data.get();
    const key = `${p.set.id}/${p.file}`;
    const mode = tileMode(p.set);
    const url = mode === "emoji" ? "" : `${p.set.root || ICONS_ROOT}${p.set.dir}/${p.file}`;
    const emoji = mode === "emoji" ? d?.yoremojiFileToEmoji[p.file] || "" : "";
    const tooltip = tileTooltip(p, d);
    const img = mode === "image" ? new Image().lazy().fill().pixelated() : null;
    const emojiText = mode === "emoji" ? makeEmojiText(emoji) : null;
    const glyph = new Box().w(24).h(24).flexRow().items("center").justify("center");
    if (img) glyph.child(img);
    if (emojiText) glyph.child(emojiText);
    const sel = activeSelection.get();
    const isSelected = !!sel && sel.setId === p.set.id && sel.file === p.file;
    const slot: TileSlot = {
      pair: p,
      key,
      glyph,
      img,
      emojiText,
      url,
      emoji,
      mode,
      tooltip,
      selected: isSelected,
    };
    tileSlots.set(tile, slot);
    liveTiles.set(key, tile);
    tile
      .own(() => {
        if (liveTiles.get(slot.key) === tile) liveTiles.delete(slot.key);
      })
      .flexRow()
      .justify("center")
      .p(4)
      .border(TILE_BORDER)
      .rounded(3)
      .cursor("pointer")
      .background(TILE_BACKGROUND)
      .aspectRatio(1)
      .hover(TILE_HOVER_STYLE)
      .selected(isSelected)
      .selectedStyle(TILE_SELECTED_STYLE)
      .tooltip(tooltip)
      .onClick(() => {
        toggleSelect(slot.pair);
      })
      .child(glyph);
    // Only realized tiles exist; the layout's 200 px overscan prefetches them.
    if (img) img.source(url);
    else if (mode === "mask") glyph.mask(url);
  }

  function recycleTile(p: Pair, tile: Widget): void {
    const slot = tileSlots.get(tile);
    if (!slot) {
      buildTile(p, tile);
      return;
    }
    const d = data.get();
    const key = `${p.set.id}/${p.file}`;
    if (liveTiles.get(slot.key) === tile) liveTiles.delete(slot.key);
    slot.key = key;
    slot.pair = p;
    liveTiles.set(key, tile);

    const sel = activeSelection.get();
    const isSelected = !!sel && sel.setId === p.set.id && sel.file === p.file;
    if (isSelected !== slot.selected) {
      slot.selected = isSelected;
      tile.selected(isSelected);
    }

    const tooltip = tileTooltip(p, d);
    if (tooltip !== slot.tooltip) {
      slot.tooltip = tooltip;
      tile.tooltip(tooltip);
    }

    const mode = tileMode(p.set);
    const url = mode === "emoji" ? "" : `${p.set.root || ICONS_ROOT}${p.set.dir}/${p.file}`;
    const emoji = mode === "emoji" ? d?.yoremojiFileToEmoji[p.file] || "" : "";
    if (mode === "mask") {
      if (slot.img) {
        slot.glyph.remove(slot.img);
        slot.img.dispose();
        slot.img = null;
      }
      if (slot.emojiText) {
        slot.glyph.remove(slot.emojiText);
        slot.emojiText.dispose();
        slot.emojiText = null;
      }
      if (slot.mode !== "mask" || slot.url !== url) {
        slot.mode = "mask";
        slot.url = url;
        slot.emoji = "";
        slot.glyph.mask(url);
      }
    } else if (mode === "emoji") {
      if (slot.mode === "mask") slot.glyph.mask(null);
      if (slot.img) {
        slot.glyph.remove(slot.img);
        slot.img.dispose();
        slot.img = null;
      }
      slot.mode = "emoji";
      slot.url = "";
      if (!slot.emojiText) {
        slot.emojiText = makeEmojiText(emoji);
        slot.emoji = emoji;
        slot.glyph.child(slot.emojiText);
      } else if (slot.emoji !== emoji) {
        slot.emoji = emoji;
        slot.emojiText.text(emoji);
      }
    } else {
      if (slot.mode === "mask") slot.glyph.mask(null);
      if (slot.emojiText) {
        slot.glyph.remove(slot.emojiText);
        slot.emojiText.dispose();
        slot.emojiText = null;
      }
      slot.mode = "image";
      slot.emoji = "";
      let createdImg = false;
      if (!slot.img) {
        slot.img = new Image().lazy().fill().pixelated();
        slot.glyph.child(slot.img);
        createdImg = true;
      }
      if (createdImg || slot.url !== url) {
        slot.url = url;
        slot.img.source(url);
      }
    }
  }

  const tileSize =
    (environmentOf(cx.window).services.pointer?.coarse?.() ?? false) ? TILE_SIZE_MOBILE : TILE_SIZE;
  const grid = new TileGrid()
    .tileSize(tileSize, tileSize)
    .tileGap(TILE_GAP)
    .tileInset(8)
    .overscan(200);
  let tilesById = new Map<string, Pair>();
  grid.onTileNeeded((id, tile) => {
    const pair = tilesById.get(id);
    if (!pair) throw new TypeError(`Glyphs tile is absent from the current key set: ${id}`);
    buildTile(pair, tile);
  });
  grid.onTileRecycle((id, tile) => {
    const pair = tilesById.get(id);
    if (!pair) throw new TypeError(`Glyphs tile is absent from the current key set: ${id}`);
    recycleTile(pair, tile);
  });
  effect(() => {
    tilesById = new Map(visible.get().map((pair) => [`${pair.set.id}/${pair.file}`, pair]));
    untrack(() => grid.keys([...tilesById.keys()]));
  });
  scrollPane.child(grid);
  scrollPane.child(
    new EmptyState(undefined, { variant: "padded-overlay" })
      .bindText(
        computed(() => {
          const q = search.get();
          const label = active.get() === ALL_SET_ID ? "all sets" : setById(active.get()).label;
          return q ? `No matches for "${q}" in ${label}.` : `Nothing in ${label}.`;
        }),
      )
      .bindVisible(computed(() => data.get() !== null && !parked.get() && !filtered.get().length)),
  );

  // `slotPx` is the classic's 160px sidebar column, divider included.
  const main = new SplitView(sidebarSlot, scrollPane, {
    persistKey: "glyphs.sidebar.w",
    slotPx: 160,
    min: 120,
    max: 320,
  });

  // ── statusbar ──
  // One inline line rebuilt on selection/filter/set change; the set label is
  // a hyperlink to its upstream source when one is configured.
  function sep(): Text {
    return new Text().style("inline").text("  ·  ");
  }
  function setLabelWidget(set: IconSet): Text | Link {
    return set.source
      ? new Link(set.source, set.label)
      : new Text().style("inline").text(set.label);
  }
  function nounCredit(d: GlyphData, file: string): Text {
    const a = propertyAt(d.nounAttribution, file);
    const span = new Text().style("inline");
    if (!a || typeof a === "string")
      return span.text("(attribution missing — add to noun-project/attribution.json)");
    span.child(new Text().style("inline").text(`"${a.name}" icon by ${a.creator} from `));
    span.child(
      a.url ? new Link(a.url, "Noun Project") : new Text().style("inline").text("Noun Project"),
    );
    span.child(new Text().style("inline").text(" CC BY 3.0"));
    return span;
  }
  const statusLine = bindWidget(() => {
    const line = new Text().style("inline");
    const d = data.get();
    if (!d) return line;
    const sel = activeSelection.get();
    const parts: Array<Text | Link> = [];
    if (sel) {
      const set = setById(sel.setId);
      const stem = sel.file.replace(/\.svg$/, "");
      const emoji = set.id === "yoremoji" ? d.yoremojiFileToEmoji[sel.file] || "" : "";
      parts.push(setLabelWidget(set), new Text().style("inline").text(stem));
      if (emoji) {
        parts.push(
          new Text().style("inline").text(emoji),
          new Text().style("inline").text(codepointLabel(emoji)),
        );
      }
      if (set.id === "noun-project") parts.push(nounCredit(d, sel.file));
    } else {
      const q = search.get();
      const filteredCount = filtered.get().length;
      const totalCount = pairs.get().length;
      const summary = q
        ? `${String(filteredCount)} of ${String(totalCount)} icons match "${q}"`
        : `${String(totalCount)} icons`;
      const isAll = active.get() === ALL_SET_ID;
      parts.push(
        isAll ? new Text().style("inline").text("all sets") : setLabelWidget(setById(active.get())),
        new Text().style("inline").text(summary),
      );
    }
    parts.forEach((p, i) => {
      if (i > 0) line.child(sep());
      line.child(p);
    });
    return line;
  });
  const status = new StatusBar().tabularNums().child(statusLine);

  // ── actions + keymap (GPUI style: named actions; chords dispatch them) ──
  // Step the selection through the rendered grid; the model index is the
  // address, so scrolling reveals a model index without retaining tile widgets.
  function navGrid(step: "left" | "right" | "up" | "down" | "home" | "end"): void {
    const list = visible.get();
    if (!list.length) return;
    const cols = grid.columnCount();
    const sel = activeSelection.get();
    let idx = sel ? list.findIndex((p) => p.set.id === sel.setId && p.file === sel.file) : -1;
    if (idx < 0) {
      idx = step === "up" || step === "left" || step === "end" ? list.length - 1 : 0;
    } else {
      if (step === "left") idx = Math.max(0, idx - 1);
      else if (step === "right") idx = Math.min(list.length - 1, idx + 1);
      else if (step === "up") idx = Math.max(0, idx - cols);
      else if (step === "down") idx = Math.min(list.length - 1, idx + cols);
      else if (step === "home") idx = 0;
      else idx = list.length - 1;
    }
    const p = list[idx];
    if (!p) throw new RangeError(`Icon selection index ${String(idx)} is out of range`);
    selection.set({ setId: p.set.id, file: p.file });
    grid.revealIndex(idx);
  }
  cx.window.addCommand(
    new Command("glyphs.focus-search", "Search")
      .icon("search")
      .group("Glyphs")
      .shortcut("/", "mod+f")
      .onRun(() => searchBox.focus()),
  );
  cx.window.titleCommands([]);
  // The filter field is a toolbar item; the slot's default is just that field.
  cx.window.addToolbarItem(
    new ToolbarItem("glyphs.search", "Search").icon("search").content(searchBox),
  );
  cx.window.toolbar(["glyphs.search"], { id: "main" });
  for (const step of ["left", "right", "up", "down", "home", "end"] as const) {
    cx.action(`select-${step}`, () => {
      navGrid(step);
    });
  }
  cx.bindKeys({
    arrowleft: "select-left",
    arrowright: "select-right",
    arrowup: "select-up",
    arrowdown: "select-down",
    home: "select-home",
    end: "select-end",
  });

  const root = cx.window;
  root.title("Glyphs").fill().child(main).child(status);

  return {
    root,
    park: () => {
      parked.set(true);
    },
    unpark: () => {
      parked.set(false);
    },
    ready,
  };
}

export function buildGlyphsView(window: Window): GlyphsView {
  const {
    handle: { park, unpark, ready },
    dispose,
  } = mountView(window, glyphsView);
  return { park, unpark, dispose, ready };
}
