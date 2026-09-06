// flash-window.ts — the driver for Flash. The toolkit view (view.ts) builds
// the menubar (File / Movie / Help) + statusbar chrome and hands this file
// the empty stage host via `.hostEl()`; this file owns the catalog picker
// (search + tile grid over the Internet Archive's Flash Games collection),
// the per-movie Ruffle iframe (loaded fresh per movie — Ruffle can't
// hot-swap), the state overlays, and the recents/menu logic.
//
// DOM-FREE (#627 Phase 3 §5): checked with the no-DOM lib by
// tsconfig.nodom.json. It builds its own stage/catalog/player markup with
// native DOM construction (never `wrapUnknown`) — mounting the
// built stage into the opaque `.hostEl()` handout goes through `Host.mount`).
// The movie iframe
// itself — element creation, mount/removal, and the postMessage handshake's
// origin + source-window verification — is owned by
// `sdk/platform/iframe-host.ts`'s `PlayerFrameHost`, the "ContentFrame/
// iframe" platform capability this file shares with retro-window.ts (see
// that module's header for the design). player.js (the GUEST half, running
// inside the iframe) stays a classic script, untouched here.

import { alertDialog } from "../../dialog.ts";
import { pickPath } from "../../file-picker.ts";
import { readBlob, stat } from "../../vfs/index.ts";
import { entryFilename } from "../../file-handlers.ts";
import type { Box } from "../../../sdk/gui/toolkit.ts";
import { adoptElementWhenRooted, elementWindow } from "../../../sdk/platform/dom.ts";
import { createPlayerFrameHost, type FramePost } from "../../../sdk/platform/iframe-host.ts";
import { searchGames, resolveSwf, thumbUrl, type CatalogGame } from "./store.ts";

const MOVIE_EXTS = ["swf", "spl"];

// The sdk/gui/menu.ts `MenuItem` shape this driver produces, restated
// locally (a structural subset) so this DOM driver stays independent of an
// app-facing import per the driver-file convention.
export interface FlashMenuItem {
  label?: string;
  action?: () => void;
  separator?: boolean;
  disabled?: boolean;
  indicator?: string;
  current?: boolean;
}

const RECENT_KEY = "yore.flash.recent";
const MAX_RECENT = 8;

// No-DOM app code (tsconfig.nodom.json's webworker lib has no `localStorage`),
// so the global is read through a minimal structural cast — same pattern as
// executor/wine/terminal's stores — rather than `any`.
const g = globalThis as {
  localStorage?: { getItem(k: string): string | null; setItem(k: string, v: string): void };
};

// Tile accent colors, looped for visual variety behind missing thumbnails.
const TILE_COLORS = [
  "#3b5dc9",
  "#257179",
  "#38b764",
  "#b13e53",
  "#5d275d",
  "#29366f",
  "#41a6f6",
  "#7b5e2a",
];

function loadRecents(): string[] {
  try {
    const v = JSON.parse(g.localStorage?.getItem(RECENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter((p: unknown) => typeof p === "string") : [];
  } catch {
    return [];
  }
}

function saveRecents(paths: string[]): void {
  try {
    g.localStorage?.setItem(RECENT_KEY, JSON.stringify(paths.slice(0, MAX_RECENT)));
  } catch {
    // Quota / private mode — recents are a nicety, not state.
  }
}

function isMovieFilename(name: string): boolean {
  const lower = name.toLowerCase();
  return MOVIE_EXTS.some((e) => lower.endsWith("." + e));
}

// The stage styling (data-state: catalog|loading|playing|error). Bare
// selectors — the shadow root is the scope. Modeled on wasm4-window.ts.
const STAGE_CSS = `
.fl-stage {
  position: relative; width: 100%; height: 100%; overflow: hidden;
  background: var(--bg-window); display: flex; flex-direction: column;
}
.fl-catalog { display: flex; flex-direction: column; width: 100%; height: 100%; overflow: hidden; }
.fl-stage:not([data-state="catalog"]) .fl-catalog { display: none; }
.fl-toolbar { flex-shrink: 0; }
.fl-search {
  flex: 1; min-width: 0; font-size: 13px; padding: 2px 6px;
  background: var(--bg-input); border: 1px solid rgb(var(--c-fg) / 0.2); color: inherit;
}
.fl-open-btn { flex-shrink: 0; white-space: nowrap; }
.fl-grid {
  display: flex; flex-wrap: wrap; gap: 6px; padding: 8px; flex: 1;
  overflow-y: auto; align-content: flex-start;
}
.fl-grid-msg { margin: auto; color: rgb(var(--c-fg) / 0.5); font-size: 14px; }
.fl-tile {
  flex: 1 1 132px; min-width: 132px; max-width: 200px; display: flex;
  flex-direction: column; padding: 0; cursor: var(--cursor-pointer);
  background: var(--tile-color, var(--bg-button)); color: #f4f4f4; border: none;
  overflow: hidden; transition: filter 0.1s; text-align: left;
}
.fl-tile:hover { filter: brightness(1.15); }
.fl-tile:active { filter: brightness(0.85); }
.fl-tile-thumb { display: block; width: 100%; aspect-ratio: 4 / 3; line-height: 0; background: rgb(0 0 0 / 0.18); }
.fl-tile-thumb img { display: block; width: 100%; height: 100%; object-fit: cover; }
.fl-tile-label {
  display: block; padding: 5px 7px; font-size: 12px;
  text-shadow: 0 1px 2px rgb(0 0 0 / 0.5); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.fl-grid-spacer { flex: 1 1 132px; max-width: 200px; height: 0; pointer-events: none; }
.fl-player { position: absolute; inset: 0; display: flex; background: #000; }
.fl-stage:not([data-state="playing"]) .fl-player { display: none; }
.fl-frame { flex: 1; width: 100%; height: 100%; border: 0; display: block; }
.fl-back-btn {
  position: absolute; top: 8px; left: 8px; z-index: 20; display: flex;
  align-items: center; gap: 4px; padding: 3px 8px; background: rgb(0 0 0 / 0.55);
  color: #f4f4f4; border: 1px solid rgb(255 255 255 / 0.2); cursor: var(--cursor-pointer);
  font-size: 13px; opacity: 0; transition: opacity 0.15s;
}
.fl-player:hover .fl-back-btn { opacity: 1; }
.fl-back-btn:hover { background: rgb(0 0 0 / 0.75); }
.fl-loading, .fl-error {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 14px; background: #000; color: #9a9a9a;
}
.fl-stage:not([data-state="loading"]) .fl-loading { display: none; }
.fl-stage:not([data-state="error"]) .fl-error { display: none; }
.fl-loading-logo { width: 40px; height: 40px; background-color: #c8c8c8; }
@keyframes fl-pulse { 0%, 100% { opacity: 0.4; } 50% { opacity: 0.85; } }
.fl-loading-logo { animation: fl-pulse 1.4s ease-in-out infinite; }
.fl-loading-msg { font-size: 16px; letter-spacing: 0.06em; }
.fl-error { padding: 24px; text-align: center; }
.fl-err-icon { width: 32px; height: 32px; background-color: #b13e53; }
.fl-errmsg { margin: 0; font-size: 14px; color: #d06a7c; max-width: 300px; }
.fl-err-back-btn { margin-top: 4px; padding: 4px 16px; cursor: var(--cursor-pointer); }
`;

interface Movie {
  name: string;
  started: boolean;
}

export interface FlashSink {
  setStatus(text: string): void;
}

export interface FlashDriver {
  loadMovie(entry: unknown): Promise<void>;
  openMoviePicker(): Promise<void>;
  backToCatalog(): void;
  isPlaying(): boolean;
  fileMenuItems(): FlashMenuItem[];
  movieMenuItems(): FlashMenuItem[];
  helpMenuItems(): FlashMenuItem[];
  teardown(): void;
}

// Icon + label glyph pair for a bordered button (`icon` first, `label`
// after — the classic markup's element-then-text-node order, reproduced
// here as two element children since `HTMLElement` has no bare-text-node append).
function iconLabel(btn: HTMLElement, iconClasses: string[], label: string): void {
  const icon = document.createElement("span");
  for (const c of iconClasses) icon.classList.add(c);
  btn.append(icon);
  const labelEl = document.createElement("span");
  labelEl.textContent = label;
  btn.append(labelEl);
}

interface Stage {
  stage: HTMLElement;
  gridEl: HTMLElement;
  playerEl: HTMLElement;
  searchEl: HTMLInputElement;
  loadingMsgEl: HTMLElement;
  errMsgEl: HTMLElement;
  openBtn: HTMLElement;
  backBtn: HTMLElement;
  errBackBtn: HTMLElement;
}

function buildStage(): Stage {
  const stage = document.createElement("div");
  stage.classList.add("fl-stage");
  stage.dataset["state"] = "catalog";

  const catalog = document.createElement("div");
  catalog.classList.add("fl-catalog");

  const toolbar = document.createElement("div");
  toolbar.classList.add("fl-toolbar");
  toolbar.classList.add("yore-toolbar");

  const searchEl = document.createElement("input");
  searchEl.classList.add("fl-search");
  searchEl.setAttribute("type", "search");
  searchEl.setAttribute("placeholder", "Search Flash games…");
  searchEl.setAttribute("aria-label", "Search Flash games");

  const openBtn = document.createElement("button");
  openBtn.classList.add("yore-toolbar-btn");
  openBtn.classList.add("fl-open-btn");
  openBtn.setAttribute("type", "button");
  openBtn.setAttribute("data-act", "open");
  iconLabel(openBtn, ["px-icon", "px-folder"], "Open from Files…");

  toolbar.append(searchEl);
  toolbar.append(openBtn);

  const gridEl = document.createElement("div");
  gridEl.classList.add("fl-grid");
  gridEl.setAttribute("aria-live", "polite");

  catalog.append(toolbar);
  catalog.append(gridEl);

  const playerEl = document.createElement("div");
  playerEl.classList.add("fl-player");
  const backBtn = document.createElement("button");
  backBtn.classList.add("fl-back-btn");
  backBtn.setAttribute("title", "Back to catalog");
  iconLabel(backBtn, ["px-icon", "px-chevron-left"], "Catalog");
  playerEl.append(backBtn);

  const loadingEl = document.createElement("div");
  loadingEl.classList.add("fl-loading");
  loadingEl.setAttribute("aria-live", "polite");
  const loadingLogo = document.createElement("span");
  loadingLogo.classList.add("px-icon");
  loadingLogo.classList.add("px-zap");
  loadingLogo.classList.add("fl-loading-logo");
  const loadingMsgEl = document.createElement("span");
  loadingMsgEl.classList.add("fl-loading-msg");
  loadingMsgEl.textContent = "Loading…";
  loadingEl.append(loadingLogo);
  loadingEl.append(loadingMsgEl);

  const errorEl = document.createElement("div");
  errorEl.classList.add("fl-error");
  const errIcon = document.createElement("span");
  errIcon.classList.add("px-icon");
  errIcon.classList.add("px-info-box");
  errIcon.classList.add("fl-err-icon");
  const errMsgEl = document.createElement("p");
  errMsgEl.classList.add("fl-errmsg");
  const errBackBtn = document.createElement("button");
  errBackBtn.classList.add("fl-err-back-btn");
  errBackBtn.textContent = "Back to Catalog";
  errorEl.append(errIcon);
  errorEl.append(errMsgEl);
  errorEl.append(errBackBtn);

  stage.append(catalog);
  stage.append(playerEl);
  stage.append(loadingEl);
  stage.append(errorEl);

  return {
    stage,
    gridEl,
    playerEl,
    searchEl,
    loadingMsgEl,
    errMsgEl,
    openBtn,
    backBtn,
    errBackBtn,
  };
}

export function createFlashDriver(container: Box, sink: FlashSink): FlashDriver {
  const {
    stage,
    gridEl,
    playerEl,
    searchEl,
    loadingMsgEl,
    errMsgEl,
    openBtn,
    backBtn,
    errBackBtn,
  } = buildStage();
  adoptElementWhenRooted(stage, STAGE_CSS);
  container.__deprecated_el.append(stage);

  const frames = createPlayerFrameHost(playerEl, "fl-frame");
  let framePost: FramePost | null = null;
  let movie: Movie | null = null;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let searchSeq = 0; // guards against out-of-order search responses

  function setState(state: string): void {
    stage.dataset["state"] = state;
  }

  function showError(msg: string): void {
    errMsgEl.textContent = msg;
    setState("error");
    sink.setStatus(msg);
  }

  // ── Catalog (paginated + infinite-scroll) ───────────────────────────────
  const PAGE_SIZE = 60;
  let catalogQuery = "";
  let catalogLoaded = 0; // tiles rendered so far for catalogQuery
  let catalogTotal = 0; // response.numFound — total matches in the collection
  let loadingPage = false;
  let spacerEls: HTMLElement[] = []; // the trailing flex spacers, tracked (no querySelectorAll on HTMLElement)

  function gridMessage(text: string): void {
    gridEl.replaceChildren();
    spacerEls = [];
    const msg = document.createElement("div");
    msg.classList.add("fl-grid-msg");
    msg.textContent = text;
    gridEl.append(msg);
  }

  function catalogStatus(): void {
    if (!catalogTotal) return;
    const n = catalogTotal.toLocaleString();
    sink.setStatus(
      catalogLoaded < catalogTotal ? `${catalogLoaded} of ${n} Flash games` : `${n} Flash games`,
    );
  }

  // Start a fresh search (new query): reset the grid to page 0.
  async function runSearch(query: string): Promise<void> {
    const seq = ++searchSeq;
    catalogQuery = query;
    catalogLoaded = 0;
    catalogTotal = 0;
    loadingPage = true;
    gridMessage("Searching…");
    let page;
    try {
      page = await searchGames(query, { rows: PAGE_SIZE, start: 0 });
    } catch (err) {
      if (seq !== searchSeq) return;
      console.warn("[flash] catalog search failed:", err);
      gridMessage("Couldn’t reach the Internet Archive.");
      loadingPage = false;
      return;
    }
    if (seq !== searchSeq) return; // a newer search superseded this one
    gridEl.replaceChildren();
    spacerEls = [];
    gridEl.scrollTop = 0;
    if (!page.games.length) {
      gridMessage("No games found.");
      sink.setStatus("No games found");
      loadingPage = false;
      return;
    }
    catalogTotal = page.total;
    appendTiles(page.games, 0);
    catalogLoaded = page.games.length;
    catalogStatus();
    loadingPage = false;
  }

  // Append the next page for the CURRENT query (infinite scroll).
  async function loadMore(): Promise<void> {
    if (loadingPage || catalogLoaded >= catalogTotal) return;
    const seq = searchSeq;
    loadingPage = true;
    let page;
    try {
      page = await searchGames(catalogQuery, { rows: PAGE_SIZE, start: catalogLoaded });
    } catch (err) {
      console.warn("[flash] catalog page load failed:", err);
      loadingPage = false;
      return;
    }
    if (seq !== searchSeq) return; // a new search reset the grid mid-fetch
    if (!page.games.length) {
      catalogTotal = catalogLoaded; // upstream ran dry — stop paging
    } else {
      appendTiles(page.games, catalogLoaded);
      catalogLoaded += page.games.length;
    }
    catalogStatus();
    loadingPage = false;
  }

  // Append tiles for `games`, coloring by absolute index so the palette stays
  // continuous across pages. Keeps the flex spacers pinned at the end.
  function appendTiles(games: CatalogGame[], startIndex: number): void {
    for (const s of spacerEls) s.remove();
    spacerEls = [];
    games.forEach((game, i) => {
      const tile = document.createElement("button");
      tile.classList.add("fl-tile");
      tile.setAttribute("type", "button");
      tile.style.setProperty("--tile-color", TILE_COLORS[(startIndex + i) % TILE_COLORS.length]);

      const thumb = document.createElement("span");
      thumb.classList.add("fl-tile-thumb");
      const img = document.createElement("img");
      img.setAttribute("src", thumbUrl(game.id));
      img.setAttribute("alt", "");
      img.setAttribute("loading", "lazy");
      // The proxy sends ACAO:* + CORP; crossorigin lets the <img> load under
      // COEP require-corp. Drop it on error → the colored tile remains.
      img.setAttribute("crossorigin", "anonymous");
      (() => {
        const controller = new AbortController();
        img.addEventListener("error", () => img.remove(), { signal: controller.signal });
        return () => controller.abort();
      })();
      thumb.append(img);
      tile.append(thumb);

      const label = document.createElement("span");
      label.classList.add("fl-tile-label");
      label.textContent = game.year ? `${game.title} (${game.year})` : game.title;
      tile.append(label);

      (() => {
        const controller = new AbortController();
        tile.addEventListener("click", () => void launchCatalogGame(game), {
          signal: controller.signal,
        });
        return () => controller.abort();
      })();
      gridEl.append(tile);
    });
    // Spacers absorb flex-grow on the last row so tiles keep a uniform width.
    for (let i = 0; i < 8; i++) {
      const spacer = document.createElement("div");
      spacer.classList.add("fl-grid-spacer");
      gridEl.append(spacer);
      spacerEls.push(spacer);
    }
  }

  // Fetch the next page when scrolled near the bottom.
  function onGridScroll(): void {
    if (gridEl.scrollTop + gridEl.clientHeight >= gridEl.scrollHeight - 400) void loadMore();
  }

  async function launchCatalogGame(game: CatalogGame): Promise<void> {
    setState("loading");
    loadingMsgEl.textContent = `Loading ${game.title}…`;
    try {
      const { url, name } = await resolveSwf(game.id);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      bootMovie(buf, game.title || name);
    } catch (err) {
      console.warn("[flash] catalog launch failed:", err);
      showError(
        `Couldn’t load “${game.title}”: ${String((err as { message?: unknown } | null)?.message || err)}`,
      );
    }
  }

  // ── Movie playback (the Ruffle iframe) ──────────────────────────────────
  function refreshStatus(): void {
    if (!movie) sink.setStatus("Browsing catalog");
    else if (!movie.started) sink.setStatus(`Loading ${movie.name}…`);
    else sink.setStatus(movie.name);
  }

  function post(msg: unknown): void {
    framePost?.post(msg);
  }

  // Boot a fresh Ruffle iframe on the given .swf bytes. Shared by the catalog,
  // VFS Open, and openFile paths. `buf` is transferred into the iframe. The
  // handshake (player-ready → load → movie-started/movie-error) is scoped
  // per boot by the frame host itself — a stale callback from a replaced
  // iframe can never fire again (see PlayerFrameHost.boot's doc comment).
  function bootMovie(buf: ArrayBuffer, name: string): void {
    movie = { name, started: false };
    refreshStatus();
    const thisMovie = movie;
    framePost = frames.boot("js/apps/flash/player.html", (data) => {
      const msg = data as { type?: string; message?: unknown } | null;
      if (msg?.type === "player-ready") {
        framePost?.post({ cmd: "load", name: thisMovie.name, swf: buf }, [buf]);
      } else if (msg?.type === "movie-started") {
        thisMovie.started = true;
        refreshStatus();
      } else if (msg?.type === "movie-error") {
        showError(String(msg.message || "Ruffle couldn’t play this movie."));
      }
    });
    setState("playing");
  }

  async function loadMovie(entryVal: unknown): Promise<void> {
    const entry = entryVal as { path: string; origName?: string; label?: string; name?: string };
    const name = entry.origName || entry.label || entry.name || "movie";
    if (!isMovieFilename(entryFilename(entry))) {
      alertDialog(`“${name}” isn’t a Flash movie Flash recognises. Supported: .swf .spl`, {
        title: "Unknown movie type",
      });
      return;
    }
    let buf: ArrayBuffer;
    try {
      buf = await (await readBlob(entry.path)).arrayBuffer();
    } catch (e) {
      alertDialog(
        `Couldn’t read “${name}”: ${String((e as { message?: unknown } | null)?.message || e)}`,
        { title: "Flash" },
      );
      return;
    }
    if (entry.path) rememberRecent(entry.path);
    bootMovie(buf, name);
  }

  function stopMovie(): void {
    frames.clear();
    framePost = null;
    movie = null;
  }

  function backToCatalog(): void {
    stopMovie();
    setState("catalog");
    refreshStatus();
  }

  // ── Recents + pickers ───────────────────────────────────────────────────
  function rememberRecent(path: string): void {
    saveRecents([path, ...loadRecents().filter((p) => p !== path)]);
  }

  async function openMoviePicker(): Promise<void> {
    const path = await pickPath({
      title: "Open Movie",
      mode: "file",
      startPath: "/Home",
      okLabel: "Open",
      parent: elementWindow(stage),
    });
    if (!path) return;
    const entry = await stat(path);
    if (entry) await loadMovie(entry);
  }

  async function openRecent(path: string): Promise<void> {
    let entry: Awaited<ReturnType<typeof stat>> | null = null;
    try {
      entry = await stat(path);
    } catch {
      // fall through to the missing-file handling below
    }
    if (!entry) {
      saveRecents(loadRecents().filter((p) => p !== path));
      alertDialog(`“${path}” is gone — removed from Recent Movies.`, { title: "Flash" });
      return;
    }
    await loadMovie(entry);
  }

  // ── Menus ───────────────────────────────────────────────────────────────
  function fileMenuItems(): FlashMenuItem[] {
    const items: FlashMenuItem[] = [{ label: "Open Movie…", action: () => void openMoviePicker() }];
    if (movie) {
      items.push({ label: "Back to Catalog", action: () => backToCatalog() });
    }
    const recents = loadRecents();
    if (recents.length) {
      items.push({ separator: true });
      for (const p of recents) {
        items.push({ label: p.split("/").pop(), action: () => void openRecent(p) });
      }
      items.push({ separator: true });
      items.push({ label: "Clear Recent Movies", action: () => saveRecents([]) });
    }
    return items;
  }

  function movieMenuItems(): FlashMenuItem[] {
    const running = !!movie?.started;
    return [
      { label: "Rewind", disabled: !running, action: () => post({ cmd: "rewind" }) },
      { label: "Play", disabled: !running, action: () => post({ cmd: "play" }) },
      { label: "Pause", disabled: !running, action: () => post({ cmd: "pause" }) },
    ];
  }

  function helpMenuItems(): FlashMenuItem[] {
    return [
      {
        label: "About Flash",
        action: () =>
          alertDialog(
            "Flash — plays .swf Flash movies and games.\n\n" +
              "Browse the Internet Archive’s curated Flash Games collection, or " +
              "open your own .swf files.\n\n" +
              "Powered by Ruffle (vendored), a Flash Player emulator.",
            { title: "About Flash" },
          ),
      },
    ];
  }

  // ── Wire catalog chrome + initial load ──────────────────────────────────
  (() => {
    const controller = new AbortController();
    searchEl.addEventListener(
      "input",
      () => {
        if (searchTimer) clearTimeout(searchTimer);
        searchTimer = setTimeout(() => void runSearch(searchEl.value), 250);
      },
      { signal: controller.signal },
    );
    return () => controller.abort();
  })();
  (() => {
    const controller = new AbortController();
    gridEl.addEventListener("scroll", () => onGridScroll(), { signal: controller.signal });
    return () => controller.abort();
  })();
  (() => {
    const controller = new AbortController();
    openBtn.addEventListener("click", () => void openMoviePicker(), { signal: controller.signal });
    return () => controller.abort();
  })();
  (() => {
    const controller = new AbortController();
    backBtn.addEventListener("click", () => backToCatalog(), { signal: controller.signal });
    return () => controller.abort();
  })();
  (() => {
    const controller = new AbortController();
    errBackBtn.addEventListener("click", () => backToCatalog(), { signal: controller.signal });
    return () => controller.abort();
  })();

  void runSearch("");

  return {
    loadMovie,
    openMoviePicker,
    backToCatalog,
    isPlaying: () => !!movie,
    fileMenuItems,
    movieMenuItems,
    helpMenuItems,
    teardown(): void {
      if (searchTimer) clearTimeout(searchTimer);
      frames.teardown();
      framePost = null;
      movie = null;
    },
  };
}
