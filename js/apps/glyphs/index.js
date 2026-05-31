// Glyphs — Character Map–style browser for every icon and emoji in the
// project. Loads img/icons/manifest.json (built by
// scripts/build-icon-manifest.py) and renders one entry per set under a
// left-side sidebar, defaulted to "All". The grid shows images only — no
// per-tile name labels — and supports a single-selection model. Click a
// tile to select it; details (set, filename, px-class, emoji char) appear
// in the statusbar.
//
// Render strategy: monochrome sets (pixelarticons / hackernoon / pc)
// paint via CSS mask + currentColor so they pick up the theme; full-
// color sets (dotto / noun-project / hackernoon brands+purcats) render
// as raw <img>. The grid uses CSS Grid auto-fill; the IntersectionObserver
// hydrates only the visible band so the browser handles 2000+ tiles
// without ballooning the image cache.
//
// Shell is built with pc-ui (VStack + HStack + TextField + cb-* custom
// elements) but the tile grid itself is built imperatively from a ref —
// the lazy-hydration observer needs raw DOM access and recreating 2000+
// reactive Solid components per filter change would defeat the
// optimization.

import { createMutable, createEffect, onMount, onCleanup, untrack } from "solid-js";
import {
  defineApp,
  VStack,
  HStack,
  Box,
  TextField,
  Sidebar,
  SidebarSection,
  SidebarItem,
  Statusbar,
  useKeyHandler,
} from "pc-ui";
import { tooltip } from "../../tooltip.js";

// Inline style objects for the static JSX-level chrome (body, toolbar,
// search, main split, sidebar, grid container, statusbar). Per-tile
// hover/selected states need :hover and class-based descendant rules,
// so the .glyphs-tile / .glyphs-tile-glyph / .glyphs-sidebar-count /
// .glyphs-empty rules stay in a per-shadow stylesheet adopted via the
// manifest's `styles` — same pattern as the tasks row sheet.
const bodyStyle = {
  display: "flex",
  flexDirection: "column",
  height: "100%",
  minWidth: 0,
  boxSizing: "border-box",
};
const toolbarStyle = {
  flex: "0 0 auto",
  padding: 8,
  borderBottom: "1px solid rgb(var(--c-accent) / 0.35)",
  background: "rgb(var(--c-accent) / 0.04)",
};
const searchStyle = { width: "100%", boxSizing: "border-box" };
const mainSplitStyle = {
  flex: "1 1 auto",
  display: "flex",
  minHeight: 0,
  minWidth: 0,
};
const sidebarStyle = { flex: "0 0 160px", minWidth: 160 };
const gridStyle = {
  flex: "1 1 auto",
  overflow: "auto",
  padding: 8,
  display: "grid",
  // Fixed tile size — icon (24px) + 4px padding each side.
  gridTemplateColumns: "repeat(auto-fill, 32px)",
  gap: 4,
  alignContent: "start",
  justifyContent: "start",
  // Isolation — see note in original style.css. Prevents 2000+ grid
  // items from forcing a global layout pass on every system reflow.
  contain: "layout style",
};
const statusbarStyle = { fontVariantNumeric: "tabular-nums" };

const GLYPHS_TILE_CSS = `
.glyphs-sidebar-count {
  opacity: 0.55;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
}
.glyphs-tile {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
  border: 1px solid transparent;
  border-radius: 3px;
  cursor: var(--cursor-pointer);
  background: rgb(var(--c-accent) / 0.03);
  aspect-ratio: 1;
  content-visibility: auto;
  contain-intrinsic-size: 32px 32px;
}
.glyphs-tile:hover {
  background: rgb(var(--c-accent) / 0.14);
  border-color: rgb(var(--c-accent) / 0.5);
}
.glyphs-tile.is-selected {
  background: rgb(var(--c-accent) / 0.28);
  border-color: rgb(var(--c-accent));
}
.glyphs-tile-glyph {
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.glyphs-tile-glyph.mono {
  background-color: currentColor;
  mask: var(--icon) center/contain no-repeat;
  -webkit-mask: var(--icon) center/contain no-repeat;
}
.glyphs-tile-glyph img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  image-rendering: pixelated;
}
/* Match the upstream-source link color to the surrounding text — the
   accent-colored default would highlight the set label out of place. */
cb-statusbar a { color: inherit; }
/* Spans the auto-fill grid columns so the "no matches" placeholder
   centers across the whole row. */
cb-empty.glyphs-empty {
  grid-column: 1 / -1;
  padding: 32px;
}
`;
let _glyphsTileSheet = null;
function glyphsTileSheet() {
  if (_glyphsTileSheet) return _glyphsTileSheet;
  if (typeof CSSStyleSheet !== "function") return null;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(GLYPHS_TILE_CSS);
  } catch {
    sheet.replace(GLYPHS_TILE_CSS).catch(() => {});
  }
  _glyphsTileSheet = sheet;
  return _glyphsTileSheet;
}

const ICONS_ROOT = "img/icons/";

// Per-set metadata: label + directory + render mode + upstream source.
// `dir`         → directory containing the SVGs. Combined with `root` (or
//                 the default ICONS_ROOT) to build per-tile URLs.
// `root`        → optional base path override. Defaults to ICONS_ROOT;
//                 sets vendored outside img/icons/ (e.g. the cursor pack
//                 under img/cursors/) declare it explicitly.
// `mono: true`  → currentColor mask render (mask: url(...)).
// `mono: false` → raw <img> (preserves multi-color art — cursors carry
//                 both black inner fill and white outer outline, which
//                 a mask would collapse into a single color).
// `source`      → URL the statusbar links to when a tile in this set
//                 is selected. Omit for sets with no upstream (e.g. our
//                 own custom glyphs under pc/).
const SETS = [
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

// Virtual "all" set — iterates every other set in order. Render mode is
// per-tile (each carries its source set), not per-grid.
const ALL_SET_ID = "all";

// Sidebar groupings — header → list of set ids. Each item shows a short
// variant label + count badge. Sets with zero icons in the manifest are
// skipped at render time.
const SIDEBAR_GROUPS = [
  { header: null, items: [{ id: ALL_SET_ID, label: "All" }] },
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

// Format every codepoint in an emoji grapheme as `U+xxxx`, joined with
// spaces. ZWJ joiners (U+200D) and variation selectors (U+FE0F) are
// included so the reader can see the full sequence — e.g.
// `🙂‍↔️` → `U+1F642 U+200D U+2194 U+FE0F`.
function codepointLabel(emoji) {
  if (!emoji) return "";
  return Array.from(emoji)
    .map((c) => "U+" + c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0"))
    .join(" ");
}

// Set-label cell for the statusbar — a hyperlink to the upstream source
// when one is configured, plain text otherwise (e.g. our own pc/ set).
function setLabelNode(set) {
  if (!set.source) return set.label;
  const link = document.createElement("a");
  link.href = set.source;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = set.label;
  return link;
}

// Append a list of (string | Node) parts to a container, with the OS
// statusbar separator (`  ·  `) between each.
function appendParts(container, parts) {
  parts.forEach((p, i) => {
    if (i > 0) container.append("  ·  ");
    if (p instanceof Node) container.appendChild(p);
    else container.append(String(p));
  });
}

function Glyphs() {
  /** @type {HTMLInputElement | null} */
  let searchEl = null;
  /** @type {HTMLElement | null} */
  let gridEl = null;
  /** @type {HTMLElement | null} */
  let sidebarEl = null;
  /** @type {HTMLElement | null} */
  let statusEl = null;
  /** @type {IntersectionObserver | null} */
  let tileObserver = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let searchTimer = null;

  const state = createMutable({
    /** @type {Record<string, string[]> | null} */
    manifest: null,
    /** @type {Record<string, string> | null} — file → emoji char */
    dottoFileToEmoji: null,
    /** @type {Record<string, {name:string, creator:string, url?:string}> | null} */
    nounAttribution: null,
    active: ALL_SET_ID,
    search: "",
    /** @type {{ setId: string, file: string } | null} */
    selection: null,
  });

  // Load manifest + dotto emoji map + noun-project attribution in parallel.
  onMount(async () => {
    const [m, dm, na] = await Promise.all([
      fetch(ICONS_ROOT + "manifest.json")
        .then((r) => r.json())
        .catch(() => ({})),
      fetch(ICONS_ROOT + "dotto/emoji-map.json")
        .then((r) => r.json())
        .catch(() => ({})),
      fetch(ICONS_ROOT + "noun-project/attribution.json")
        .then((r) => r.json())
        .catch(() => ({})),
    ]);
    // Reverse lookup: filename → emoji char.
    /** @type {Record<string, string>} */
    const f2e = {};
    for (const [emoji, file] of Object.entries(dm || {}))
      f2e[/** @type {string} */ (file)] = emoji;
    state.dottoFileToEmoji = f2e;
    state.nounAttribution = na;
    state.manifest = m;
  });

  onCleanup(() => {
    if (tileObserver) tileObserver.disconnect();
    if (searchTimer) clearTimeout(searchTimer);
  });

  // Build the sidebar once the manifest lands.
  createEffect(() => {
    if (!state.manifest || !sidebarEl) return;
    renderSidebar();
  });

  // Rebuild the tile grid on manifest / active / search changes.
  // Selection touches state.selection but via untrack — selection-only
  // mutations only need to repaint .is-selected on a tile, not redo
  // the whole filter+build pass.
  createEffect(() => {
    if (!state.manifest || !gridEl) return;
    // Touch tracked deps explicitly so the effect re-runs on these.
    void state.active;
    void state.search;
    renderGrid();
  });

  // Statusbar tracks selection and the count summary.
  createEffect(() => {
    if (!state.manifest || !statusEl) return;
    void state.active;
    void state.search;
    void state.selection;
    void state.dottoFileToEmoji;
    void state.nounAttribution;
    renderStatusbar();
  });

  useKeyHandler((e) => {
    // useKeyHandler already skips text-input events; / and Cmd-F only
    // need to fire when search is NOT focused.
    if (e.key === "/" || ((e.metaKey || e.ctrlKey) && e.key === "f")) {
      if (searchEl) {
        searchEl.focus();
        searchEl.select();
      }
      return true;
    }
    if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      if (
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "Home" ||
        e.key === "End"
      ) {
        return navGrid(e.key);
      }
    }
    return false;
  });

  function renderSidebar() {
    const sidebar = sidebarEl;
    if (!sidebar) return;
    while (sidebar.firstChild) sidebar.removeChild(sidebar.firstChild);
    function makeItem(id, label, count) {
      const lbl = document.createElement("span");
      lbl.textContent = label;
      const cnt = document.createElement("span");
      cnt.className = "glyphs-sidebar-count";
      cnt.textContent = String(count);
      return SidebarItem(
        { value: id, active: id === state.active },
        lbl,
        cnt,
      );
    }
    const allTotal = SETS.reduce((n, s) => n + (state.manifest[s.id]?.length || 0), 0);
    for (const group of SIDEBAR_GROUPS) {
      const sectionChildren = [];
      for (const item of group.items) {
        const count =
          item.id === ALL_SET_ID ? allTotal : state.manifest[item.id]?.length || 0;
        if (item.id !== ALL_SET_ID && count === 0) continue;
        sectionChildren.push(makeItem(item.id, item.label, count));
      }
      if (sectionChildren.length > 0) {
        sidebar.appendChild(
          SidebarSection({ header: group.header || undefined }, ...sectionChildren),
        );
      }
    }
  }

  function renderGrid() {
    const grid = gridEl;
    if (!grid) return;
    const q = state.search;
    const isAll = state.active === ALL_SET_ID;

    // Build the (set, file) pairs to render. For 'all', concatenate every
    // set in order; otherwise just the active set's files.
    /** @type {Array<[typeof SETS[number], string]>} */
    const pairs = [];
    if (isAll) {
      for (const s of SETS) {
        for (const f of state.manifest[s.id] || []) pairs.push([s, f]);
      }
    } else {
      const s = SET_BY_ID[state.active];
      for (const f of state.manifest[state.active] || []) pairs.push([s, f]);
    }
    const filtered = q ? pairs.filter(([, f]) => f.toLowerCase().includes(q)) : pairs;

    while (grid.firstChild) grid.removeChild(grid.firstChild);

    if (!filtered.length) {
      const empty = document.createElement("cb-empty");
      empty.className = "glyphs-empty";
      const setLabel = isAll ? "all sets" : SET_BY_ID[state.active].label;
      empty.textContent = q ? `No matches for "${q}" in ${setLabel}.` : `Nothing in ${setLabel}.`;
      grid.appendChild(empty);
    } else {
      const frag = document.createDocumentFragment();
      for (const [set, file] of filtered) {
        frag.appendChild(buildTile(set, file));
      }
      grid.appendChild(frag);
    }

    // If the previous selection isn't in the currently-rendered set, drop
    // it — statusbar would otherwise show stale details. Untracked so the
    // selection write doesn't loop back into this effect.
    const sel = untrack(() => state.selection);
    if (sel) {
      const stillVisible = filtered.some(([s, f]) => s.id === sel.setId && f === sel.file);
      if (!stillVisible) state.selection = null;
    }
    resetTileObserver(grid);
  }

  // Tiles show only the image — no per-tile name. Selection state is
  // indicated by the `.is-selected` class; statusbar carries the details.
  //
  // Lazy resource hookup: we DO NOT set `--icon` (mask URL) or `<img src>`
  // until the tile enters the viewport. `content-visibility: auto` skips
  // off-screen layout/paint, but it does NOT skip style resolution — the
  // browser fetches and decodes every `mask: url(...)` immediately,
  // holding the bitmap in its image cache long after the tile (or the
  // whole app window) is gone. With 1700+ mono tiles in the "All" tab
  // that adds up to a heavy persistent cache footprint. Wiring the
  // resources via tileObserver means tiles that scroll past the viewport
  // only ever fetch their resource on demand, and the unscrolled ones
  // never fetch at all.
  function buildTile(set, file) {
    const tile = document.createElement("div");
    tile.className = "glyphs-tile";
    const sel = untrack(() => state.selection);
    if (sel && sel.setId === set.id && sel.file === file) {
      tile.classList.add("is-selected");
    }
    tile.dataset.setId = set.id;
    tile.dataset.file = file;
    const stem = file.replace(/\.svg$/, "");
    tooltip(
      tile,
      set.id === "dotto" ? state.dottoFileToEmoji?.[file] || stem : stem,
    );
    tile.dataset.iconUrl = `${set.root || ICONS_ROOT}${set.dir}/${file}`;
    tile.dataset.mono = set.mono ? "1" : "0";

    const glyph = document.createElement("div");
    glyph.className = "glyphs-tile-glyph" + (set.mono ? " mono" : "");
    if (!set.mono) {
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      glyph.appendChild(img);
    }
    tile.appendChild(glyph);

    return tile;
  }

  // Hydrate / dehydrate a tile based on viewport visibility.
  // See buildTile comment for the rationale.
  function hydrateTile(tile) {
    if (tile.dataset.hydrated === "1") return;
    tile.dataset.hydrated = "1";
    const url = tile.dataset.iconUrl;
    if (!url) return;
    const glyph = tile.firstElementChild;
    if (!glyph) return;
    if (tile.dataset.mono === "1") {
      glyph.style.setProperty("--icon", `url(${encodeURI(url)})`);
    } else {
      const img = glyph.querySelector("img");
      if (img) img.src = url;
    }
  }

  function dehydrateTile(tile) {
    if (tile.dataset.hydrated !== "1") return;
    tile.dataset.hydrated = "0";
    const glyph = tile.firstElementChild;
    if (!glyph) return;
    if (tile.dataset.mono === "1") {
      glyph.style.removeProperty("--icon");
    } else {
      const img = glyph.querySelector("img");
      if (img) img.removeAttribute("src");
    }
  }

  function resetTileObserver(grid) {
    if (tileObserver) {
      tileObserver.disconnect();
      tileObserver = null;
    }
    tileObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) hydrateTile(entry.target);
          else dehydrateTile(entry.target);
        }
      },
      { root: grid, rootMargin: "200px 0px" },
    );
    for (const tile of grid.querySelectorAll(".glyphs-tile")) {
      tileObserver.observe(tile);
    }
  }

  // Move the selection one step (or to an endpoint) in the rendered grid.
  function navGrid(key) {
    const grid = gridEl;
    if (!grid) return false;
    const tiles = /** @type {HTMLElement[]} */ ([...grid.querySelectorAll(".glyphs-tile")]);
    if (!tiles.length) return false;
    const cs = getComputedStyle(grid);
    const cols = Math.max(1, cs.gridTemplateColumns.split(" ").filter(Boolean).length);
    let idx = tiles.findIndex((t) => t.classList.contains("is-selected"));
    if (idx < 0) {
      idx = key === "ArrowUp" || key === "ArrowLeft" || key === "End" ? tiles.length - 1 : 0;
    } else {
      switch (key) {
        case "ArrowLeft":
          idx = Math.max(0, idx - 1);
          break;
        case "ArrowRight":
          idx = Math.min(tiles.length - 1, idx + 1);
          break;
        case "ArrowUp":
          idx = Math.max(0, idx - cols);
          break;
        case "ArrowDown":
          idx = Math.min(tiles.length - 1, idx + cols);
          break;
        case "Home":
          idx = 0;
          break;
        case "End":
          idx = tiles.length - 1;
          break;
      }
    }
    selectTile(tiles[idx]);
    tiles[idx].scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  }

  function selectTile(tile) {
    const setId = tile.dataset.setId;
    const file = tile.dataset.file;
    if (!setId || !file) return;
    const sel = untrack(() => state.selection);
    const isSame = sel && sel.setId === setId && sel.file === file;
    state.selection = isSame ? null : { setId, file };
    const grid = gridEl;
    if (!grid) return;
    grid
      .querySelectorAll(".glyphs-tile.is-selected")
      .forEach((t) => t.classList.remove("is-selected"));
    if (state.selection) tile.classList.add("is-selected");
  }

  function renderStatusbar() {
    const status = statusEl;
    if (!status) return;
    status.replaceChildren();

    // cb-statusbar is a flex container, which strips whitespace at the
    // start/end of anonymous flex items — that eats the space after our
    // " · " separators wherever the next part is an element (the upstream
    // link, the noun-project credit). Wrap the whole line in a single span
    // so the flex layer sees one child and whitespace collapses normally.
    const line = document.createElement("span");
    /** @type {(string|Node)[]} */
    const parts = [];
    if (state.selection) {
      const set = SET_BY_ID[state.selection.setId];
      if (!set) return;
      const stem = state.selection.file.replace(/\.svg$/, "");
      const emoji =
        set.id === "dotto" ? state.dottoFileToEmoji?.[state.selection.file] || "" : "";
      parts.push(setLabelNode(set), stem);
      if (emoji) parts.push(emoji, codepointLabel(emoji));
      if (set.id === "noun-project") parts.push(nounProjectCredit(state.selection.file));
    } else {
      const counts = countsFor(state.active, state.search);
      const isAll = state.active === ALL_SET_ID;
      const summary = state.search
        ? `${counts.filtered} of ${counts.total} icons match "${state.search}"`
        : `${counts.total} icons`;
      const setLabel = isAll ? "all sets" : setLabelNode(SET_BY_ID[state.active]);
      parts.push(setLabel, summary);
    }
    appendParts(line, parts);
    status.appendChild(line);
  }

  // Build the Noun Project credit line. Format is the one Noun Project
  // asks for ("<Name>" icon by Creator from Noun Project CC BY 3.0), with
  // "Noun Project" hyperlinked directly to that icon's page (URL stored
  // on the attribution entry — the original Noun-Project filenames carry
  // the icon id, so the source URL is the most reliable thing to keep
  // around). Missing entries surface as a "(attribution missing)"
  // placeholder so the gap is obvious in the UI.
  function nounProjectCredit(file) {
    const a = state.nounAttribution && state.nounAttribution[file];
    if (!a) {
      const span = document.createElement("span");
      span.textContent = "(attribution missing — add to noun-project/attribution.json)";
      return span;
    }
    const span = document.createElement("span");
    span.append('"', a.name, '" icon by ', a.creator, " from ");
    if (a.url) {
      const link = document.createElement("a");
      link.href = a.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Noun Project";
      span.appendChild(link);
    } else {
      span.append("Noun Project");
    }
    span.append(" CC BY 3.0");
    return span;
  }

  function countsFor(activeId, query) {
    const isAll = activeId === ALL_SET_ID;
    /** @type {Array<[typeof SETS[number], string]>} */
    const pairs = isAll
      ? SETS.flatMap((s) =>
          (state.manifest[s.id] || []).map((f) => /** @type {[any, string]} */ ([s, f])),
        )
      : (state.manifest[activeId] || []).map(
          (f) => /** @type {[any, string]} */ ([SET_BY_ID[activeId], f]),
        );
    const q = (query || "").toLowerCase();
    const filtered = q ? pairs.filter(([, f]) => f.toLowerCase().includes(q)) : pairs;
    return { filtered: filtered.length, total: pairs.length };
  }

  return VStack(
    { style: bodyStyle },
    Box(
      { style: toolbarStyle },
      TextField({
        style: searchStyle,
        placeholder: "Filter by name…",
        autocomplete: "off",
        spellcheck: false,
        ariaLabel: "Filter glyphs",
        ref: (el) => {
          searchEl = el;
        },
        onInput: (v) => {
          // Debounce — rebuilding 2000+ tiles per keystroke is what makes
          // typing into the filter feel like quicksand. 120ms is the
          // typical typeahead sweet spot.
          if (searchTimer) clearTimeout(searchTimer);
          searchTimer = setTimeout(() => {
            searchTimer = null;
            state.search = v.trim().toLowerCase();
          }, 120);
        },
      }),
    ),
    HStack(
      { style: mainSplitStyle },
      // Sidebar's items are populated imperatively by renderSidebar()
      // once the manifest lands (it calls SidebarSection / SidebarItem
      // directly so each rebuild can mutate the DOM without re-routing
      // through Solid). We pass `ref` so renderSidebar gets the host.
      Sidebar({
        style: sidebarStyle,
        onChange: (v) => {
          state.active = v;
        },
        ref: (el) => {
          sidebarEl = el;
        },
      }),
      Box({
        style: gridStyle,
        ref: (el) => {
          gridEl = el;
        },
        onClick: (e) => {
          const tile = /** @type {HTMLElement} */ (e.target).closest(".glyphs-tile");
          if (tile) selectTile(tile);
        },
      }),
    ),
    Statusbar({
      style: statusbarStyle,
      ref: (el) => {
        statusEl = el;
      },
    }),
  );
}

export const { create } = defineApp({
  id: "glyphs",
  title: "Glyphs",
  size: [640, 540],
  minWidth: 360,
  minHeight: 320,
  styles: [glyphsTileSheet()].filter(Boolean),
  component: Glyphs,
});
