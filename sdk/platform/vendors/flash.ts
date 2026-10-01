// Renderer-private retained Flash console realization. App code exchanges
// only movie bytes, playback commands, status, and file-picker requests. This
// adapter owns the catalog DOM, the per-movie Ruffle iframe, postMessage
// handshake, styles, browser events, and native teardown.

import { adoptElementWhenRooted } from "../renderer/dom/dom.ts";
import { createPlayerFrameHost, type FramePost } from "../renderer/dom/iframe-host.ts";
import { searchGames, resolveSwf, thumbUrl, type CatalogGame } from "./flash-catalog.ts";
import type { FlashConsoleAction, FlashConsoleState } from "../renderer/flash-console-contract.ts";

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

export interface FlashConsoleCallbacks {
  readonly onOpenFileRequested: () => void;
  readonly onStatus: (message: string) => void;
  readonly onState: (state: FlashConsoleState) => void;
}

export interface FlashConsoleSurface {
  command(action: FlashConsoleAction): void;
  dispose(): void;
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

export function createFlashConsoleSurface(
  host: HTMLElement,
  callbacks: FlashConsoleCallbacks,
): FlashConsoleSurface {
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
  host.append(stage);

  const lifecycle = new AbortController();
  let disposed = false;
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
    callbacks.onStatus(msg);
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
    callbacks.onStatus(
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
      if (disposed || seq !== searchSeq) return;
      console.warn("[flash] catalog search failed:", err);
      gridMessage("Couldn’t reach the Internet Archive.");
      loadingPage = false;
      return;
    }
    if (disposed || seq !== searchSeq) return; // a newer search superseded this one
    gridEl.replaceChildren();
    spacerEls = [];
    gridEl.scrollTop = 0;
    if (!page.games.length) {
      gridMessage("No games found.");
      callbacks.onStatus("No games found");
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
      if (disposed) return;
      console.warn("[flash] catalog page load failed:", err);
      loadingPage = false;
      return;
    }
    if (disposed || seq !== searchSeq) return; // a new search reset the grid mid-fetch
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
      img.addEventListener("error", () => img.remove(), { signal: lifecycle.signal });
      thumb.append(img);
      tile.append(thumb);

      const label = document.createElement("span");
      label.classList.add("fl-tile-label");
      label.textContent = game.year ? `${game.title} (${game.year})` : game.title;
      tile.append(label);

      tile.addEventListener("click", () => void launchCatalogGame(game), {
        signal: lifecycle.signal,
      });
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
      if (disposed) return;
      console.warn("[flash] catalog launch failed:", err);
      showError(
        `Couldn’t load “${game.title}”: ${String((err as { message?: unknown } | null)?.message || err)}`,
      );
    }
  }

  // ── Movie playback (the Ruffle iframe) ──────────────────────────────────
  function refreshStatus(): void {
    callbacks.onState({ name: movie?.name ?? null, started: movie?.started ?? false });
    if (!movie) callbacks.onStatus("Browsing catalog");
    else if (!movie.started) callbacks.onStatus(`Loading ${movie.name}…`);
    else callbacks.onStatus(movie.name);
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
    framePost = frames.boot("sdk/platform/vendors/flash/player.html", (data) => {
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

  // ── Wire catalog chrome + initial load ──────────────────────────────────
  searchEl.addEventListener(
    "input",
    () => {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(() => void runSearch(searchEl.value), 250);
    },
    { signal: lifecycle.signal },
  );
  gridEl.addEventListener("scroll", () => onGridScroll(), { signal: lifecycle.signal });
  openBtn.addEventListener("click", callbacks.onOpenFileRequested, { signal: lifecycle.signal });
  backBtn.addEventListener("click", () => backToCatalog(), { signal: lifecycle.signal });
  errBackBtn.addEventListener("click", () => backToCatalog(), { signal: lifecycle.signal });

  void runSearch("");

  return {
    command(action): void {
      if (action.type === "load-movie") {
        bootMovie(action.bytes.slice().buffer, action.name);
        return;
      }
      if (action.type === "back-to-catalog") {
        backToCatalog();
        return;
      }
      post({ cmd: action.type });
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (searchTimer) clearTimeout(searchTimer);
      lifecycle.abort();
      frames.teardown();
      framePost = null;
      movie = null;
      stage.remove();
    },
  };
}
