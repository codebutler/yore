// Glyphs view — the Character Map–style icon browser on the sdk/gui toolkit
// (no template.html, no style.css — the toolkit owns the DOM; this file is
// gate-checked DOM-free). Loads img/icons/manifest.json and renders a sidebar
// of sets, a filter box, a lazy grid of tiles, and a statusbar with details.
//
// Render strategy (faithful to the original): monochrome sets paint via
// currentColor mask so they follow the theme; color sets render as <img>.
// Tiles carry NO resource until they enter the viewport — one shared
// viewportHydrator attaches the mask/src on entry and detaches on exit, so
// the browser's image cache stays bounded to "visible + buffer" instead of
// accumulating all 2000+ icons. While the window is hidden the grid parks
// (visible list → empty), releasing every tile; reopening re-renders from
// state, so the user sees the same view they left.

import {
  Window,
  Box,
  Widget,
  Span,
  Link,
  Img,
  Sidebar,
  SplitView,
  SearchField,
  StatusBar,
  Toolbar,
  EmptyState,
  each,
  bindWidget,
  viewportHydrator,
  signal,
  computed,
  effect,
  accent,
  type SidebarGroup,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";

const ICONS_ROOT = "img/icons/";
const ALL_SET_ID = "all";

interface IconSet {
  id: string;
  label: string;
  dir: string;
  root?: string;
  mono: boolean;
  source?: string;
}

// Per-set metadata — label, directory, render mode, upstream source (linked
// from the statusbar). `root` overrides ICONS_ROOT for sets vendored elsewhere
// (the cursor pack). `mono: false` keeps multi-color art (cursors carry black
// fill + white outline, which a mask would collapse).
const SETS: IconSet[] = [
  {
    id: "pixelarticons",
    label: "Pixelarticons v2",
    dir: "pixelarticons",
    mono: true,
    source: "https://pixelarticons.com/",
  },
  {
    id: "pixelarticons-v1",
    label: "Pixelarticons v1",
    dir: "pixelarticons/v1",
    mono: true,
    source: "https://github.com/halfmage/pixelarticons/tree/v1.8.2",
  },
  {
    id: "pixelarticons-cursors",
    label: "Pixelarticons Cursors",
    dir: "pixelarticons/svg",
    root: "img/cursors/",
    mono: false,
    source: "https://pixelarticons.com/free/svg-cursors/",
  },
  {
    id: "hackernoon-regular",
    label: "HackerNoon Reg.",
    dir: "hackernoon/regular",
    mono: true,
    source: "https://github.com/hackernoon/pixel-icon-library",
  },
  {
    id: "hackernoon-solid",
    label: "HackerNoon Solid",
    dir: "hackernoon/solid",
    mono: true,
    source: "https://github.com/hackernoon/pixel-icon-library",
  },
  {
    id: "hackernoon-brands",
    label: "HackerNoon Brands",
    dir: "hackernoon/brands",
    mono: true,
    source: "https://github.com/hackernoon/pixel-icon-library",
  },
  {
    id: "hackernoon-purcats",
    label: "HackerNoon Purcats",
    dir: "hackernoon/purcats",
    mono: true,
    source: "https://github.com/hackernoon/pixel-icon-library",
  },
  {
    id: "noun-project",
    label: "Noun Project",
    dir: "noun-project",
    mono: true,
    source: "https://thenounproject.com/",
  },
  { id: "pc", label: "Custom", dir: "pc", mono: true },
  {
    id: "dotto",
    label: "Dotto Emoji",
    dir: "dotto",
    mono: false,
    source: "https://github.com/meritite-union/dotto-emoji",
  },
];
const SET_BY_ID = Object.fromEntries(SETS.map((s) => [s.id, s]));

// Sidebar groupings — header → set ids with short variant labels. Zero-count
// sets are skipped at render.
const SIDEBAR_GROUPS = [
  { header: undefined, items: [{ id: ALL_SET_ID, label: "All" }] },
  {
    header: "Pixelarticons",
    items: [
      { id: "pixelarticons-v1", label: "Icons v1" },
      { id: "pixelarticons", label: "Icons v2" },
      { id: "pixelarticons-cursors", label: "Cursors" },
    ],
  },
  {
    header: "HackerNoon",
    items: [
      { id: "hackernoon-regular", label: "Regular" },
      { id: "hackernoon-solid", label: "Solid" },
      { id: "hackernoon-brands", label: "Brands" },
      { id: "hackernoon-purcats", label: "Purcats" },
    ],
  },
  {
    header: "Other",
    items: [
      { id: "noun-project", label: "Noun Project" },
      { id: "pc", label: "Custom" },
      { id: "dotto", label: "Dotto Emoji" },
    ],
  },
];

interface GlyphData {
  manifest: Record<string, string[]>;
  dottoFileToEmoji: Record<string, string>;
  nounAttribution: Record<string, { name: string; creator: string; url?: string }>;
}
interface Pair {
  set: IconSet;
  file: string;
}
interface Selection {
  setId: string;
  file: string;
}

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
}

function glyphsView(cx: ViewCx): { root: Window } & Omit<GlyphsView, "dispose"> {
  // ── state ──
  const data = signal<GlyphData | null>(null);
  const active = signal(ALL_SET_ID);
  const search = signal("");
  const selection = signal<Selection | null>(null);
  const parked = signal(false);

  // Load manifest + dotto emoji map + noun-project attribution in parallel;
  // everything renders reactively once `data` lands.
  void (async () => {
    const json = (url: string) =>
      fetch(url)
        .then((r) => r.json())
        .catch(() => ({}));
    const [manifest, dottoMap, nounAttribution] = await Promise.all([
      json(ICONS_ROOT + "manifest.json"),
      json(ICONS_ROOT + "dotto/emoji-map.json"),
      json(ICONS_ROOT + "noun-project/attribution.json"),
    ]);
    const dottoFileToEmoji: Record<string, string> = {};
    for (const [emoji, file] of Object.entries(dottoMap as Record<string, string>)) {
      dottoFileToEmoji[file] = emoji;
    }
    data.set({ manifest, dottoFileToEmoji, nounAttribution });
  })();

  // ── derived ──
  const pairs = computed<Pair[]>(() => {
    const d = data.get();
    if (!d) return [];
    const ids = active.get() === ALL_SET_ID ? SETS.map((s) => s.id) : [active.get()];
    const out: Pair[] = [];
    for (const id of ids) {
      const set = SET_BY_ID[id];
      for (const file of d.manifest[id] || []) out.push({ set, file });
    }
    return out;
  });
  const filtered = computed<Pair[]>(() => {
    const q = search.get();
    return q ? pairs.get().filter((p) => p.file.toLowerCase().includes(q)) : pairs.get();
  });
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
    cx.chrome.activate();
  }

  // ── widgets ──
  // The raw field text lives in its own signal; `search` (what filtering
  // reads) trails it through the debounce below.
  const searchText = signal("");
  const searchBox = new SearchField(searchText, { placeholder: "Filter by name…" }).grow();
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
  const toolbar = new Toolbar().child(searchBox);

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
    return new Sidebar(groups, active).grow();
  });
  // 159, not 160: SplitView's divider is an extra 1px sibling next to this
  // pane (not baked into a border like help's), so pane A's own width drops
  // by that 1px to keep the total sidebar-column width — and therefore the
  // grid pane's width — pixel-identical to the classic layout.
  sidebarSlot.flexCol().w(159).minW(159).flexNone();

  // ── the grid ──
  // Structure: an outer scroll pane (also the hydrator's viewport root and the
  // empty-state overlay's positioning parent) around the each()-driven tile
  // grid. The grid template lives ON the each container — its children are the
  // tiles, so THEY become the grid items.
  const scrollPane = new Box().grow().scroll().p(8).relative();
  const hydrator = viewportHydrator(scrollPane, 200);

  function buildTile(p: Pair): Widget {
    const d = data.get();
    const stem = p.file.replace(/\.svg$/, "");
    const url = `${p.set.root || ICONS_ROOT}${p.set.dir}/${p.file}`;
    const img = p.set.mono ? null : new Img();
    const glyph = new Box().w(24).h(24);
    if (img) glyph.child(img);
    const tile = new Box()
      .flexRow()
      .justify("center")
      .p(4)
      .border("transparent")
      .rounded(3)
      .cursor("pointer")
      .bg(accent(0.03))
      .aspectRatio(1)
      .contentVisibility(32, 32)
      .hover((s) => s.bg(accent(0.14)).border(accent(0.5)))
      .selected(
        computed(() => {
          const sel = activeSelection.get();
          return !!sel && sel.setId === p.set.id && sel.file === p.file;
        }),
        (s) => s.bg(accent(0.28)).border(accent()),
      )
      .tooltip(p.set.id === "dotto" ? d?.dottoFileToEmoji[p.file] || stem : stem)
      .onClick(() => toggleSelect(p))
      .child(glyph);
    // Lazy resource hookup: nothing fetches until the tile scrolls into the
    // viewport (+buffer); scrolled-away tiles release their resource again.
    hydrator.observe(
      tile,
      () => (img ? img.src(url) : glyph.mask(url)),
      () => (img ? img.src(null) : glyph.mask(null)),
    );
    return tile;
  }

  const grid = each(visible, buildTile)
    .colsAutoFill(32)
    .gap(4)
    .alignContent("start")
    .justify("start")
    .containLayout();
  scrollPane.child(grid).child(
    new EmptyState()
      .bindText(
        computed(() => {
          const q = search.get();
          const label = active.get() === ALL_SET_ID ? "all sets" : SET_BY_ID[active.get()].label;
          return q ? `No matches for "${q}" in ${label}.` : `Nothing in ${label}.`;
        }),
      )
      .bindVisible(computed(() => data.get() !== null && !parked.get() && !filtered.get().length)),
  );

  const main = new SplitView(sidebarSlot, scrollPane, {
    persistKey: "glyphs.sidebar.w",
    min: 120,
    max: 320,
  })
    .grow()
    .minH(0);

  // ── statusbar ──
  // One inline line rebuilt on selection/filter/set change; the set label is
  // a hyperlink to its upstream source when one is configured.
  function sep(): Widget {
    return new Span().text("  ·  ");
  }
  function setLabelWidget(set: IconSet): Widget {
    return set.source ? new Link(set.source, set.label) : new Span().text(set.label);
  }
  function nounCredit(d: GlyphData, file: string): Widget {
    const a = d.nounAttribution[file];
    const span = new Span();
    if (!a) return span.text("(attribution missing — add to noun-project/attribution.json)");
    span.child(new Span().text(`"${a.name}" icon by ${a.creator} from `));
    span.child(a.url ? new Link(a.url, "Noun Project") : new Span().text("Noun Project"));
    span.child(new Span().text(" CC BY 3.0"));
    return span;
  }
  const statusLine = bindWidget(() => {
    const line = new Span();
    const d = data.get();
    if (!d) return line;
    const sel = activeSelection.get();
    const parts: Widget[] = [];
    if (sel) {
      const set = SET_BY_ID[sel.setId];
      const stem = sel.file.replace(/\.svg$/, "");
      const emoji = set.id === "dotto" ? d.dottoFileToEmoji[sel.file] || "" : "";
      parts.push(setLabelWidget(set), new Span().text(stem));
      if (emoji) {
        parts.push(new Span().text(emoji), new Span().text(codepointLabel(emoji)));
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
        isAll ? new Span().text("all sets") : setLabelWidget(SET_BY_ID[active.get()]),
        new Span().text(summary),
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
    const cols = grid.trackCount();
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
    grid.scrollChildIntoView(idx);
  }
  cx.action("focus-search", () => searchBox.focus());
  for (const step of ["left", "right", "up", "down", "home", "end"] as const) {
    cx.action(`select-${step}`, () => navGrid(step));
  }
  cx.bindKeys({
    "/": "focus-search",
    "mod+f": "focus-search",
    arrowleft: "select-left",
    arrowright: "select-right",
    arrowup: "select-up",
    arrowdown: "select-down",
    home: "select-home",
    end: "select-end",
  });

  const root = new Window(cx.chrome)
    .title("Glyphs")
    .fill()
    .child(toolbar)
    .child(main)
    .child(status);

  return {
    root,
    park: () => parked.set(true),
    unpark: () => parked.set(false),
  };
}

export function buildGlyphsView(chrome: WindowChrome): GlyphsView {
  const { park, unpark, dispose } = mountView(chrome, glyphsView);
  return { park, unpark, dispose };
}
