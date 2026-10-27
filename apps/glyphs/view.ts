// Glyphs view — the Character Map–style icon browser on the sdk/gui toolkit
// (no template.html, no style.css — the toolkit owns the DOM; this file is
// gate-checked DOM-free). Loads img/icons/manifest.json and renders a sidebar
// of sets, a filter box, a lazy grid of tiles, and a statusbar with details.
//
// Render strategy (faithful to the original): monochrome sets paint via
// currentColor mask so they follow the theme; color sets render as <img>.
// Tiles carry NO resource until they enter the viewport — one shared
// retained visibility observation attaches the mask/src on entry and detaches on exit, so
// the browser's image cache stays bounded to "visible + buffer" instead of
// accumulating all 2000+ icons. While the window is hidden the grid parks
// (visible list → empty), releasing every tile; reopening re-renders from
// state, so the user sees the same view they left.

import {
  Box,
  Link,
  Sidebar,
  SplitView,
  SearchField,
  StatusBar,
  Command,
  ToolbarItem,
  EmptyState,
  each,
  signal,
  computed,
  effect,
  accentColor as accent,
  transparentColor as transparent,
  type SidebarGroup,
  type Window,
  type Widget,
  Style,
  Text,
  Image,
} from "../../sdk/gui/toolkit.ts";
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
import { bindWidget } from "../../sdk/gui/reactive.ts";

interface Selection {
  setId: string;
  file: string;
}

const TILE_SIZE = 32;
const TILE_GAP = 4;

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

  // Load manifest + dotto emoji map + noun-project attribution (store);
  // everything renders reactively once `data` lands.
  const ready = loadGlyphData()
    .then((d) => data.set(d))
    .catch((error: unknown) => {
      // A missing or malformed corpus leaves an empty browser, but a cold
      // open and an HMR handoff can still finish mounting the window.
      console.warn("[glyphs] could not load icon corpus:", error);
    });

  // ── derived (the join/filter logic lives in the store) ──
  const pairs = computed<Pair[]>(() => joinPairs(data.get(), active.get()));
  const filtered = computed<Pair[]>(() => filterPairs(pairs.get(), search.get()));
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
    .onInput((value) => searchText.set(value))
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
      .onChange((value) => active.set(value))
      .grow();
  });
  sidebarSlot.flexCol();

  // ── the grid ──
  // Structure: an outer scroll pane (also the hydrator's viewport root and the
  // empty-state overlay's positioning parent) around the each()-driven tile
  // grid. The grid template lives ON the each container — its children are the
  // tiles, so THEY become the grid items.
  const scrollPane = new Box().grow().scroll().p(8).relative();

  function buildTile(p: Pair): Widget {
    const d = data.get();
    const stem = p.file.replace(/\.svg$/, "");
    const url = `${p.set.root || ICONS_ROOT}${p.set.dir}/${p.file}`;
    const img = p.set.mono ? null : new Image().lazy().fill().pixelated();
    const glyph = new Box().w(24).h(24);
    if (img) glyph.child(img);
    const tile = new Box()
      .flexRow()
      .justify("center")
      .p(4)
      .border(transparent())
      .rounded(3)
      .cursor("pointer")
      .background(accent(0.03))
      .aspectRatio(1)
      .contentVisibility(32, 32)
      .hover(new Style().background(accent(0.14)).border(accent(0.5)))
      .bindSelected(
        computed(() => {
          const sel = activeSelection.get();
          return !!sel && sel.setId === p.set.id && sel.file === p.file;
        }),
      )
      .selectedStyle(new Style().background(accent(0.28)).border(accent()))
      .tooltip(p.set.id === "dotto" ? d?.dottoFileToEmoji[p.file] || stem : stem)
      .onClick(() => toggleSelect(p))
      .child(glyph);
    // Lazy resource hookup: nothing fetches until the tile scrolls into the
    // viewport (+buffer); scrolled-away tiles release their resource again.
    tile.observeVisibility(
      scrollPane,
      200,
      () => (img ? img.source(url) : glyph.mask(url)),
      () => (img ? img.source(null) : glyph.mask(null)),
    );
    return tile;
  }

  const grid = each(visible, buildTile)
    .gridAutoFill(TILE_SIZE)
    .gap(TILE_GAP)
    .alignContent("start")
    .justify("start")
    .containLayout();
  // The grid's width, kept from its own resize samples: the keyboard's column
  // count reads it, so it is right from the first frame wherever the program runs.
  let gridWidth = 0;
  grid.onResize((e) => {
    if (e.id === grid.id) gridWidth = e.width;
  });
  scrollPane.child(grid);
  scrollPane.child(
    new EmptyState(undefined, { variant: "padded-overlay" })
      .bindText(
        computed(() => {
          const q = search.get();
          const label = active.get() === ALL_SET_ID ? "all sets" : SET_BY_ID[active.get()].label;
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
    const a = d.nounAttribution[file];
    const span = new Text().style("inline");
    if (!a) return span.text("(attribution missing — add to noun-project/attribution.json)");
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
      const set = SET_BY_ID[sel.setId];
      const stem = sel.file.replace(/\.svg$/, "");
      const emoji = set.id === "dotto" ? d.dottoFileToEmoji[sel.file] || "" : "";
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
        ? `${filteredCount} of ${totalCount} icons match "${q}"`
        : `${totalCount} icons`;
      const isAll = active.get() === ALL_SET_ID;
      parts.push(
        isAll
          ? new Text().style("inline").text("all sets")
          : setLabelWidget(SET_BY_ID[active.get()]),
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
  // address, so scrolling is by child index — no held tile references.
  function navGrid(step: "left" | "right" | "up" | "down" | "home" | "end"): void {
    const list = visible.get();
    if (!list.length) return;
    const cols = Math.max(1, Math.floor((gridWidth + TILE_GAP) / (TILE_SIZE + TILE_GAP)));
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
    selection.set({ setId: p.set.id, file: p.file });
    grid.childNodes[idx]?.scrollIntoView();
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
    cx.action(`select-${step}`, () => navGrid(step));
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
    park: () => parked.set(true),
    unpark: () => parked.set(false),
    ready,
  };
}

export function buildGlyphsView(window: Window): GlyphsView {
  const { park, unpark, dispose, ready } = mountView(window, glyphsView);
  return { park, unpark, dispose, ready };
}
