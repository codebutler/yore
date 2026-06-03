// Glyphs — Character Map–style browser for every icon and emoji in the
// project. Loads img/icons/manifest.json (built by
// scripts/build-icon-manifest.py) and renders one tab per set, defaulted
// to "All". The grid shows images only — no per-tile name labels — and
// supports a single-selection model. Click a tile to select it; details
// (set, filename, px-class, emoji char) appear in the statusbar.
//
// Render strategy: monochrome sets (pixelarticons / hackernoon / pc)
// paint via CSS mask + currentColor so they pick up the theme; full-
// color sets (dotto / noun-project / hackernoon brands+purcats) render
// as raw <img>. The grid uses CSS Grid auto-fill; the browser handles
// 2000+ tiles without virtualization.
//
// Single-window app — show() reuses the existing window. Title stays
// "Glyphs"; the search/tab/selection state lives on the window so
// reopening preserves it.

import { importCss } from "../../css-import.js";
// Adopted into the window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated.
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { activateWindow } from "../../windows.js";
import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { isTextInput } from "../../keyboard.js";
import { tooltip } from "../../tooltip.js";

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

export function create() {
  let manifest = null;
  let dottoMap = null;
  let dottoFileToEmoji = null;
  // Per-icon attribution for the noun-project set. Loaded from
  // img/icons/noun-project/attribution.json; the Glyphs statusbar
  // shows credit when a noun-project tile is selected.
  let nounAttribution = null;
  let tileObserver = null;

  const state = {
    active: "all",
    search: "",
    // Selected tile: { setId, file } or null. Click toggles selection;
    // the statusbar shows details about whatever's selected.
    selection: null,
  };

  function glyphsWin() {
    return getSingletonWindow("glyphs");
  }

  // The window is isolated, so the app's template content lives in the
  // window's shadow root. All body queries route through here; chrome
  // (titlebar, close button) is NOT in this root.
  function rootOf(win) {
    return /** @type {any} */ (win.$root);
  }

  function isVisible() {
    const w = glyphsWin();
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show() {
    const win = await mountWindow({
      app: "glyphs",
      title: "Glyphs",
      singleton: true,
      minimized: true,
      minWidth: 360,
      minHeight: 320,
      width: 640,
      height: 540,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("legacy/apps/glyphs/template.html", "tpl-glyphs"),
      setup: wireUp,
    });
    // If hide() cleared the grid for memory reasons, repopulate it now
    // — the tab/search/selection state still lives in `state`, so the
    // user sees the same view they left.
    const root = rootOf(win);
    if (
      win &&
      !root.querySelector(".glyphs-tile") &&
      !root.querySelector("cb-empty.glyphs-empty")
    ) {
      renderGrid(win);
    }
    showWindowGroup(win);
  }

  function hide() {
    const w = glyphsWin();
    if (!w) return;
    // Wipe the grid so the browser can drop the cached SVG mask
    // bitmaps for whatever the user scrolled past. show() re-renders
    // from the manifest with lazy hydration so most tiles never refetch.
    if (tileObserver) {
      tileObserver.disconnect();
      tileObserver = null;
    }
    const grid = rootOf(w).querySelector("#glyphs-grid");
    if (grid) while (grid.firstChild) grid.removeChild(grid.firstChild);
    hideWindowGroup(w);
  }

  // Full teardown. Called by the registry's maybeQuit when the last
  // window closes and there's no tray icon to keep the app alive.
  // Resets closure-local singletons so the next launch reinits cleanly.
  // (Window removal is handled by the registry sweep.)
  function onQuit() {
    if (tileObserver) {
      tileObserver.disconnect();
      tileObserver = null;
    }
  }

  async function wireUp(win) {
    // Load manifest + dotto emoji map + noun-project attribution in parallel.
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
    manifest = m;
    dottoMap = dm;
    nounAttribution = na;
    // Reverse lookup: filename → emoji char (used to render the char
    // alongside the dotto tiles).
    dottoFileToEmoji = {};
    for (const [emoji, file] of Object.entries(dottoMap || {})) {
      dottoFileToEmoji[file] = emoji;
    }

    renderSidebar(win);
    wireEvents(win);
    renderGrid(win);
  }

  // Sidebar groupings — header → list of set ids. Each item shows a
  // short variant label + count badge. Sets with zero icons in the
  // manifest are skipped (e.g. an icon pack that hasn't been vendored
  // yet doesn't show as an empty row).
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

  function renderSidebar(win) {
    const sidebar = rootOf(win).querySelector("#glyphs-sidebar");
    while (sidebar.firstChild) sidebar.removeChild(sidebar.firstChild);
    function makeItem(id, label, count) {
      const it = document.createElement("cb-sidebar-item");
      it.setAttribute("value", id);
      if (id === state.active) it.setAttribute("active", "");
      const lbl = document.createElement("span");
      lbl.textContent = label;
      it.appendChild(lbl);
      const cnt = document.createElement("span");
      cnt.className = "glyphs-sidebar-count";
      cnt.textContent = String(count);
      it.appendChild(cnt);
      return it;
    }
    const allTotal = SETS.reduce((n, s) => n + (manifest[s.id]?.length || 0), 0);
    for (const group of SIDEBAR_GROUPS) {
      const section = document.createElement("cb-sidebar-section");
      if (group.header) section.setAttribute("header", group.header);
      let appended = 0;
      for (const item of group.items) {
        const count = item.id === ALL_SET_ID ? allTotal : manifest[item.id]?.length || 0;
        if (item.id !== ALL_SET_ID && count === 0) continue;
        section.appendChild(makeItem(item.id, item.label, count));
        appended++;
      }
      if (appended > 0) sidebar.appendChild(section);
    }
  }

  function wireEvents(win) {
    const root = rootOf(win);
    const sidebar = root.querySelector("#glyphs-sidebar");
    sidebar.addEventListener("sidebar-change", (e) => {
      state.active = /** @type {any} */ (e).detail.value;
      activateWindow(win);
      renderGrid(win);
    });

    const search = /** @type {HTMLInputElement} */ (root.querySelector("#glyphs-search"));
    // Debounce — rebuilding 2000+ tiles per keystroke is what makes
    // typing into the filter feel like quicksand. 120ms is the typical
    // typeahead sweet spot (slower than perception, faster than annoying).
    let searchTimer = null;
    search.addEventListener("input", () => {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        searchTimer = null;
        state.search = search.value.trim().toLowerCase();
        renderGrid(win);
      }, 120);
    });

    const grid = root.querySelector("#glyphs-grid");
    grid.addEventListener("click", (e) => {
      const tile = /** @type {HTMLElement} */ (e.target).closest(".glyphs-tile");
      if (!tile) return;
      activateWindow(win);
      selectTile(win, tile);
    });

    // Focus search on Cmd/Ctrl-F when window is active.
    win.setKeyHandler((e) => {
      if (e.key === "/" && !isTextInput(e)) {
        search.focus();
        search.select();
        return true;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "f") {
        search.focus();
        search.select();
        return true;
      }
      // Arrow navigation across the grid. Skipped while a text input is
      // focused (search bar typing should not move tiles) and while any
      // modifier key is held (those are reserved for system shortcuts).
      if (!isTextInput(e) && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        if (
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight" ||
          e.key === "ArrowUp" ||
          e.key === "ArrowDown" ||
          e.key === "Home" ||
          e.key === "End"
        ) {
          return navGrid(win, e.key);
        }
      }
      return false;
    });
  }

  // Move the selection one step (or to an endpoint) in the rendered grid.
  // Returns true if handled so the keyHandler swallows the keystroke.
  function navGrid(win, key) {
    const grid = rootOf(win).querySelector("#glyphs-grid");
    const tiles = /** @type {HTMLElement[]} */ ([...grid.querySelectorAll(".glyphs-tile")]);
    if (!tiles.length) return false;
    // Column count is the live count of resolved track sizes — accurate
    // through window resizes and zoom because we read the *computed*
    // grid-template-columns at the time of the keypress.
    const cs = getComputedStyle(grid);
    const cols = Math.max(1, cs.gridTemplateColumns.split(" ").filter(Boolean).length);
    let idx = tiles.findIndex((t) => t.classList.contains("is-selected"));
    if (idx < 0) {
      // No selection yet → first/last tile depending on direction.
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
    selectTile(win, tiles[idx]);
    // Keep the target visible. nearest avoids unnecessary scroll jumps
    // when the tile's already on-screen.
    tiles[idx].scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  }

  function renderGrid(win) {
    const grid = rootOf(win).querySelector("#glyphs-grid");
    const q = state.search;
    const isAll = state.active === ALL_SET_ID;

    // Build the (set, file) pairs to render. For 'all', concatenate every
    // set in order; otherwise just the active set's files.
    const pairs = [];
    if (isAll) {
      for (const s of SETS) {
        for (const f of manifest[s.id] || []) pairs.push([s, f]);
      }
    } else {
      const s = SET_BY_ID[state.active];
      for (const f of manifest[state.active] || []) pairs.push([s, f]);
    }
    const filtered = q ? pairs.filter(([_s, f]) => f.toLowerCase().includes(q)) : pairs;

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

    // If the previous selection isn't in the currently-rendered set,
    // drop it — otherwise the statusbar would show stale details.
    if (state.selection) {
      const stillVisible = filtered.some(
        ([s, f]) => s.id === state.selection.setId && f === state.selection.file,
      );
      if (!stillVisible) state.selection = null;
    }
    // (Re)build the intersection observer to lazy-load tile resources as
    // they enter the viewport. Tiles never seen by the user never fetch.
    resetTileObserver(grid);
    renderStatusbar(win, filtered.length, pairs.length, isAll);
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
    if (state.selection && state.selection.setId === set.id && state.selection.file === file) {
      tile.classList.add("is-selected");
    }
    tile.dataset.setId = set.id;
    tile.dataset.file = file;
    // Hover tooltip: filename stem for icon sets, the emoji character
    // for dotto. Same identifier the statusbar surfaces on select. The
    // tile lives in the window's shadow root, so the global data-tooltip
    // scraper can't see it — wire the tooltip directly on the element.
    const stem = file.replace(/\.svg$/, "");
    tooltip(tile, set.id === "dotto" ? dottoFileToEmoji[file] || stem : stem);
    // Stash the URL on dataset; the observer reads it when the tile
    // enters viewport.
    tile.dataset.iconUrl = `${set.root || ICONS_ROOT}${set.dir}/${file}`;
    tile.dataset.mono = set.mono ? "1" : "0";

    const glyph = document.createElement("div");
    glyph.className = "glyphs-tile-glyph" + (set.mono ? " mono" : "");
    if (!set.mono) {
      // Color sets render as <img>; create the element empty (no src) so
      // it doesn't fetch until hydrated.
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      glyph.appendChild(img);
    }
    tile.appendChild(glyph);

    return tile;
  }

  // Hydrate / dehydrate a tile based on viewport visibility.
  // Hydrating sets the mask URL (mono) or `<img src>` (color). Dehydrating
  // clears them — without this, scrolling through the library
  // accumulates every icon the user has passed in the browser's image
  // cache (a pool that's separate from the JS heap and only evicted under
  // memory pressure). Bi-directional hookup keeps the working set bounded
  // to roughly "what's currently visible + a small buffer."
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
      // Removing the custom property drops the only reference to the SVG
      // mask URL; the browser is then free to evict the decoded bitmap.
      glyph.style.removeProperty("--icon");
    } else {
      const img = glyph.querySelector("img");
      // Setting src to '' on an HTMLImageElement is the conventional way
      // to detach from the resource — beats removeAttribute which has
      // odd cross-browser side-effects on the layout box.
      if (img) img.removeAttribute("src");
    }
  }

  // One observer per grid render. rootMargin gives us a buffer above
  // and below so scroll never reveals empty tiles — the buffer
  // hydrates ahead of the user, and dehydrate happens as items pass
  // the same boundary going the other way.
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

  function selectTile(win, tile) {
    const setId = tile.dataset.setId;
    const file = tile.dataset.file;
    if (!setId || !file) return;
    // Same tile clicked again → deselect, so the user can clear without
    // hunting for empty space.
    const isSame =
      state.selection && state.selection.setId === setId && state.selection.file === file;
    state.selection = isSame ? null : { setId, file };
    rootOf(win)
      .querySelectorAll(".glyphs-tile.is-selected")
      .forEach((t) => t.classList.remove("is-selected"));
    if (state.selection) tile.classList.add("is-selected");
    renderStatusbar(win);
  }

  // Statusbar shows either the selection details or the count summary.
  // Counts are recomputed from current state when not provided (cheap —
  // pure manifest iteration). Built as a parts list (string | Node) so the
  // active set's label can always be a real hyperlink to its upstream
  // source, whether or not a tile is selected.
  function renderStatusbar(win, filteredCount, totalCount, isAll) {
    const status = rootOf(win).querySelector("#glyphs-status");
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
      const emoji = set.id === "dotto" ? dottoFileToEmoji[state.selection.file] || "" : "";
      parts.push(setLabelNode(set), stem);
      if (emoji) parts.push(emoji, codepointLabel(emoji));
      if (set.id === "noun-project") parts.push(nounProjectCredit(state.selection.file));
    } else {
      if (filteredCount == null) {
        const counts = countsFor(state.active, state.search);
        filteredCount = counts.filtered;
        totalCount = counts.total;
        isAll = state.active === ALL_SET_ID;
      }
      const summary = state.search
        ? `${filteredCount} of ${totalCount} icons match "${state.search}"`
        : `${totalCount} icons`;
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
    const a = nounAttribution && nounAttribution[file];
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
    const pairs = isAll
      ? SETS.flatMap((s) => (manifest[s.id] || []).map((f) => [s, f]))
      : (manifest[activeId] || []).map((f) => [SET_BY_ID[activeId], f]);
    const q = (query || "").toLowerCase();
    const filtered = q ? pairs.filter(([_s, f]) => f.toLowerCase().includes(q)) : pairs;
    return { filtered: filtered.length, total: pairs.length };
  }

  return { show, hide, isVisible, onQuit };
}
