// wasm4-window.ts — the DOM-owning driver for WASM-4. The toolkit view
// (view.ts) builds the host and hands it here through the counted deprecated
// native handoff; everything
// that genuinely needs DOM — the searchable catalog grid, the <wasm4-app>
// player, the loading/error overlays, the runtime <script>/CSS injection,
// the disk-prefix element, and the boot-fetch interceptor — is reached
// through the DOM-free `HTMLElement` platform handle (`sdk/platform/dom.ts`) plus a
// couple of program-level document seams on `sdk/platform/engine-host.ts`.
// Same seam as doom-window.ts: DOM-FREE (#627 Phase 3 §3), checked with the
// no-DOM lib by tsconfig.nodom.json — it builds its own stage markup with
// native DOM construction; mounting the built
// stage into that existing native owner is the file's one counted handoff.
//
// Shadow DOM notes:
//  - <wasm4-app> is a Lit custom element that mounts its OWN shadow root; its
//    canvas is inside that inner shadow. Keys are captured via window
//    listeners while the element is connected.
//  - The element is appended/removed to control when the runtime runs and
//    when global key listeners are active. It's not a classic SDL/emscripten
//    glue engine, so it doesn't take the shared emulator slot.

import { readBlob } from "../../vfs/index.ts";
import { pickPath } from "../../file-picker.ts";
import {
  mountToDocumentBody,
  whenElementDefined,
  type Dispose,
  adoptElementWhenRooted,
} from "../../../sdk/platform/dom.ts";
import type { Box } from "../../../sdk/gui/toolkit.ts";
import {
  loadClassicScript,
  adoptDocumentCss,
  serveBootFetch,
} from "../../../sdk/platform/engine-host.ts";

// One row of vendor/wasm4/catalog.json.
interface CatalogGame {
  label: string;
  slug: string;
}

// wasm4.js is a classic IIFE loaded once into the page; loading twice would
// re-register the custom element and throw. Module-level because it caches a
// page-lifetime resource (the injected runtime <script>), the legitimate
// immutable-ish exception — same shape as the classic app's scriptLoadPromise.
let runtimeLoadPromise: Promise<void> | null = null;
function loadRuntime(): Promise<void> {
  return (runtimeLoadPromise ??= (async () => {
    // Inject wasm4-font into the document so it's available inside shadow
    // roots. wasm4.css also has an html,body reset we don't want, so fetch
    // and extract only the @font-face rule.
    fetch("vendor/wasm4/wasm4.css")
      .then((r) => r.text())
      .then((css: string) => {
        const match = css.match(/@font-face\{[^}]+\}/);
        if (match) adoptDocumentCss("wasm4-font-face", match[0]);
      })
      .catch(() => {});

    await loadClassicScript("vendor/wasm4/wasm4.js");
  })());
}

// Bundled catalog JSON (same-origin, available offline).
let catalogPromise: Promise<CatalogGame[]> | null = null;
function loadCatalog(): Promise<CatalogGame[]> {
  return (catalogPromise ??= fetch("vendor/wasm4/catalog.json")
    .then((r) => r.json() as Promise<CatalogGame[]>)
    .catch(() => []));
}

// WASM-4 4-color palette (looped across tiles for visual variety).
const CART_COLORS = [
  "#3b5dc9",
  "#257179",
  "#38b764",
  "#b13e53",
  "#5d275d",
  "#29366f",
  "#41a6f6",
  "#7b5e2a",
];

// The classic style.css, verbatim (bare selectors — the shadow is the scope).
const STAGE_CSS = `
yore-body { padding: 0; }
.w4-stage {
  position: relative; width: 100%; height: 100%; overflow: hidden;
  background: var(--bg-window); display: flex; flex-direction: column;
}
.w4-picker { display: flex; flex-direction: column; width: 100%; height: 100%; overflow: hidden; }
.w4-stage:not([data-state="picker"]) .w4-picker { display: none; }
.w4-toolbar { flex-shrink: 0; }
.w4-search {
  flex: 1; min-width: 0; font-size: 13px; padding: 2px 6px;
  background: var(--bg-input); border: 1px solid rgb(var(--c-fg) / 0.2); color: inherit;
}
.w4-open-btn { flex-shrink: 0; white-space: nowrap; }
.w4-catalog-grid {
  display: flex; flex-wrap: wrap; gap: 6px; padding: 8px; flex: 1;
  overflow-y: auto; align-content: flex-start;
}
.w4-catalog-tile {
  flex: 1 1 104px; min-width: 104px; max-width: 168px; display: flex;
  flex-direction: column; padding: 0; cursor: var(--cursor-pointer);
  background: var(--cart-color, var(--bg-button)); color: #f4f4f4; border: none;
  overflow: hidden; transition: filter 0.1s;
}
.w4-catalog-tile:hover { filter: brightness(1.15); background: var(--cart-color, var(--bg-button)); }
.w4-catalog-tile:active { filter: brightness(0.85); }
.w4-catalog-tile[hidden] { display: none; }
.w4-catalog-spacer { flex: 1 1 104px; max-width: 168px; height: 0; pointer-events: none; }
.w4-tile-thumb { display: block; width: 100%; aspect-ratio: 1; line-height: 0; background: rgb(0 0 0 / 0.18); }
.w4-tile-thumb img {
  display: block; width: 100%; height: 100%; object-fit: cover;
  image-rendering: pixelated; image-rendering: crisp-edges;
}
.w4-tile-label {
  display: block; padding: 4px 7px; font-size: 11px; text-align: left;
  text-shadow: 0 1px 2px rgb(0 0 0 / 0.5); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.w4-player {
  position: absolute; inset: 0; display: flex; align-items: center;
  justify-content: center; background: #1a1c2c;
}
.w4-stage:not([data-state="playing"]) .w4-player { display: none; }
wasm4-app {
  display: block; width: min(100%, 100vh); height: min(100%, 100vh);
  max-width: 100%; max-height: 100%; aspect-ratio: 1;
  image-rendering: pixelated; image-rendering: crisp-edges;
}
.w4-back-btn {
  position: absolute; top: 8px; left: 8px; z-index: 20; display: flex;
  align-items: center; gap: 4px; padding: 3px 8px; background: rgb(0 0 0 / 0.55);
  color: #f4f4f4; border: 1px solid rgb(255 255 255 / 0.2); cursor: var(--cursor-pointer);
  font-size: 13px; opacity: 0; transition: opacity 0.15s;
}
.w4-player:hover .w4-back-btn { opacity: 1; }
.w4-back-btn:hover { background: rgb(0 0 0 / 0.75); }
.w4-loading-overlay {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 14px; background: #1a1c2c; color: #94b0c2;
}
.w4-stage:not([data-state="loading"]) .w4-loading-overlay { display: none; }
.w4-loading-logo { width: 36px; height: 36px; opacity: 0.6; }
@keyframes w4-pulse { 0%, 100% { opacity: 0.4; } 50% { opacity: 0.8; } }
.w4-loading-logo { animation: w4-pulse 1.4s ease-in-out infinite; }
.w4-loading-msg { font-size: 16px; letter-spacing: 0.08em; }
.w4-error-overlay {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 12px; padding: 24px;
  text-align: center; background: #1a1c2c; color: #94b0c2;
}
.w4-stage:not([data-state="error"]) .w4-error-overlay { display: none; }
.w4-err-icon { width: 32px; height: 32px; opacity: 0.7; }
.w4-errmsg { margin: 0; font-size: 14px; color: #b13e53; max-width: 260px; }
.w4-err-back-btn { margin-top: 4px; padding: 4px 16px; cursor: var(--cursor-pointer); }`;

export interface Wasm4Driver {
  openFile(entry: unknown): Promise<void>;
  teardown(): void;
}

export function createWasm4Driver(host: Box): Wasm4Driver {
  // Build the stage structure (the classic template.html stage, verbatim:
  // data-state: picker|loading|playing|error). STAGE_CSS is adopted onto the
  // stage box itself (adoptWhenRooted retries until it lands in a real root
  // — the stage isn't mounted yet at this point).
  const stage = document.createElement("div");
  stage.classList.add("w4-stage");
  stage.setAttribute("data-state", "picker");
  adoptElementWhenRooted(stage, STAGE_CSS);

  const picker = document.createElement("div");
  picker.classList.add("w4-picker");
  stage.append(picker);

  const toolbar = document.createElement("yore-toolbar");
  toolbar.classList.add("w4-toolbar");
  picker.append(toolbar);

  const searchEl = document.createElement("input");
  searchEl.classList.add("w4-search");
  searchEl.setAttribute("type", "search");
  searchEl.setAttribute("placeholder", "Search 143 games…");
  searchEl.setAttribute("aria-label", "Search games");
  toolbar.append(searchEl);

  const openBtn = document.createElement("button");
  openBtn.setAttribute("type", "button");
  openBtn.classList.add("yore-toolbar-btn");
  openBtn.classList.add("w4-open-btn");
  openBtn.dataset["act"] = "open";
  const openIcon = document.createElement("span");
  openIcon.classList.add("px-icon");
  openIcon.classList.add("px-folder");
  openBtn.append(openIcon);
  openBtn.append(document.createTextNode("Open from Files…"));
  toolbar.append(openBtn);

  const grid = document.createElement("div");
  grid.classList.add("w4-catalog-grid");
  picker.append(grid);

  const player = document.createElement("div");
  player.classList.add("w4-player");
  stage.append(player);

  const backBtn = document.createElement("button");
  backBtn.classList.add("w4-back-btn");
  backBtn.setAttribute("tabindex", "-1");
  backBtn.setAttribute("title", "Back to launcher");
  const backIcon = document.createElement("span");
  backIcon.classList.add("px-icon");
  backIcon.classList.add("px-chevron-left");
  backBtn.append(backIcon);
  backBtn.append(document.createTextNode("Launcher"));
  player.append(backBtn);

  const loadingOverlay = document.createElement("div");
  loadingOverlay.classList.add("w4-loading-overlay");
  loadingOverlay.setAttribute("aria-live", "polite");
  const loadingLogo = document.createElement("span");
  loadingLogo.classList.add("px-icon");
  loadingLogo.classList.add("px-wasm4");
  loadingLogo.classList.add("w4-loading-logo");
  loadingOverlay.append(loadingLogo);
  const loadingMsg = document.createElement("span");
  loadingMsg.classList.add("w4-loading-msg");
  loadingMsg.textContent = "Loading…";
  loadingOverlay.append(loadingMsg);
  stage.append(loadingOverlay);

  const errorOverlay = document.createElement("div");
  errorOverlay.classList.add("w4-error-overlay");
  const errIcon = document.createElement("span");
  errIcon.classList.add("px-icon");
  errIcon.classList.add("px-info-box");
  errIcon.classList.add("w4-err-icon");
  errorOverlay.append(errIcon);
  const errMsg = document.createElement("p");
  errMsg.classList.add("w4-errmsg");
  errorOverlay.append(errMsg);
  const errBackBtn = document.createElement("button");
  errBackBtn.classList.add("w4-err-back-btn");
  errBackBtn.textContent = "Back to Launcher";
  errorOverlay.append(errBackBtn);
  stage.append(errorOverlay);

  host.__deprecated_el.append(stage);

  // ── Wire the picker chrome ────────────────────────────────────────────
  (() => {
    const controller = new AbortController();
    searchEl.addEventListener("input", () => filterCatalog(searchEl.value), {
      signal: controller.signal,
    });
    return () => controller.abort();
  })();

  (() => {
    const controller = new AbortController();
    openBtn.addEventListener(
      "click",
      () => {
        void (async () => {
          const entry = await pickPath({ title: "Open WASM-4 Cart" });
          if (!entry) return;
          launchVfsCart(entry);
        })();
      },
      { signal: controller.signal },
    );
    return () => controller.abort();
  })();

  (() => {
    const controller = new AbortController();
    backBtn.addEventListener("click", () => stopCart(), { signal: controller.signal });
    return () => controller.abort();
  })();
  (() => {
    const controller = new AbortController();
    errBackBtn.addEventListener("click", () => stopCart(), { signal: controller.signal });
    return () => controller.abort();
  })();

  void populateCatalog();

  // The <wasm4-app> currently mounted in .w4-player, if any (removed on
  // relaunch/stop — this replaces a live DOM query for it).
  let currentAppEl: HTMLElement | null = null;

  // The document-body-mounted disk-prefix element <wasm4-app> reads via
  // document.getElementById at construction time (a shadow-piercing lookup
  // it does itself, so this element must live in the real document, not our
  // app's shadow root). Created lazily, torn down in teardown().
  let diskPrefixEl: HTMLElement | null = null;
  let diskPrefixDispose: Dispose | null = null;
  function ensureDiskPrefixEl(): HTMLElement {
    if (!diskPrefixEl) {
      diskPrefixEl = document.createElement("div");
      diskPrefixEl.setAttribute("id", "wasm4-disk-prefix");
      diskPrefixEl.hidden = true;
      diskPrefixDispose = mountToDocumentBody(diskPrefixEl);
    }
    return diskPrefixEl;
  }

  // Tiles built by populateCatalog — held directly so filterCatalog doesn't
  // need to re-query the grid.
  const catalogTiles: HTMLElement[] = [];

  // ── Catalog population ────────────────────────────────────────────────
  async function populateCatalog(): Promise<void> {
    const catalog = await loadCatalog();
    if (!catalog.length) return;

    for (let i = 0; i < catalog.length; i++) {
      const game = catalog[i];
      const tile = document.createElement("button");
      tile.classList.add("w4-catalog-tile");
      tile.dataset["label"] = game.label.toLowerCase();
      tile.style.setProperty("--cart-color", CART_COLORS[i % CART_COLORS.length]);

      const thumb = document.createElement("span");
      thumb.classList.add("w4-tile-thumb");
      const img = document.createElement("img");
      img.setAttribute("src", `https://wasm4.org/carts/${game.slug}.png`);
      img.setAttribute("alt", "");
      img.setAttribute("loading", "lazy");
      // wasm4.org sends ACAO:* but no CORP header; under COEP require-corp a
      // plain <img> is blocked, so load it in CORS mode via crossOrigin.
      img.setAttribute("crossorigin", "anonymous");
      // Drop the <img> if the screenshot 404s; the colored thumb box remains.
      (() => {
        const controller = new AbortController();
        img.addEventListener("error", () => img.remove(), { signal: controller.signal });
        return () => controller.abort();
      })();
      thumb.append(img);
      tile.append(thumb);

      const label = document.createElement("span");
      label.classList.add("w4-tile-label");
      label.textContent = game.label;
      tile.append(label);

      (() => {
        const controller = new AbortController();
        tile.addEventListener("click", () => launchOnlineCart(game), { signal: controller.signal });
        return () => controller.abort();
      })();
      grid.append(tile);
      catalogTiles.push(tile);
    }

    // Invisible spacers absorb flex-grow on the last row so those tiles keep the
    // same width as the rest instead of stretching.
    for (let i = 0; i < 8; i++) {
      const spacer = document.createElement("div");
      spacer.classList.add("w4-catalog-spacer");
      grid.append(spacer);
    }
  }

  function filterCatalog(query: string): void {
    const q = query.toLowerCase().trim();
    for (const tile of catalogTiles) {
      const label = tile.dataset["label"] ?? "";
      tile.hidden = q ? !label.includes(q) : false;
    }
  }

  // ── Cart loading ──────────────────────────────────────────────────────
  async function launchOnlineCart(game: CatalogGame): Promise<void> {
    setState("loading");
    loadingMsg.textContent = `Downloading ${game.label}…`;
    try {
      const url = `https://wasm4.org/carts/${game.slug}.wasm`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      await startCart(bytes, `wasm4-${game.slug}`);
    } catch (err) {
      console.error("[wasm4] online cart load failed", err);
      showError(`Could not load "${game.label}": ${(err as Error).message}`);
    } finally {
      loadingMsg.textContent = "Loading…";
    }
  }

  async function launchVfsCart(entryVal: unknown): Promise<void> {
    const entry = entryVal as { path: string; origName?: string; name?: string };
    setState("loading");
    try {
      const blob = await readBlob(entry.path);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const name = (entry.origName ?? entry.name ?? "cart").replace(/\.wasm$/i, "");
      await startCart(bytes, `wasm4-${name}`);
    } catch (err) {
      console.error("[wasm4] vfs cart load failed", err);
      showError((err as Error).message);
    }
  }

  async function startCart(bytes: Uint8Array, diskName: string): Promise<void> {
    // Load the runtime bundle (idempotent — only happens once per page load).
    await loadRuntime();
    await whenElementDefined("wasm4-app");

    // Set the disk-prefix element in the main document so the <wasm4-app>
    // component reads the right localStorage key when it connects.
    const prefixEl = ensureDiskPrefixEl();
    prefixEl.textContent = diskName;

    // Remove any previously running <wasm4-app> (disconnects its listeners).
    if (currentAppEl) {
      currentAppEl.remove();
      currentAppEl = null;
    }

    // Intercept window.fetch so <wasm4-app>'s initial "cart.wasm" boot fetch
    // returns our bytes directly — avoiding a 404 unhandled rejection that would
    // trigger the desktop BSOD handler.
    const restoreFetch = serveBootFetch("cart.wasm", bytes, "application/wasm");

    // Mount a fresh <wasm4-app> — connectedCallback triggers boot, which calls
    // fetch("cart.wasm") and gets our bytes via the interceptor above.
    const appEl = document.createElement("wasm4-app");
    player.insertBefore(appEl, backBtn);
    currentAppEl = appEl;

    // Wait for the runtime to initialize and load the cart (WebGL, AudioWorklet,
    // wasm instantiation). Restore fetch once the boot fetch has been served.
    await new Promise((res) => setTimeout(res, 600));
    restoreFetch();

    setState("playing");
  }

  function stopCart(): void {
    // Remove <wasm4-app> — disconnects window keyboard listeners.
    if (currentAppEl) {
      currentAppEl.remove();
      currentAppEl = null;
    }
    setState("picker");
  }

  // ── State helpers ─────────────────────────────────────────────────────
  function setState(state: string): void {
    stage.setAttribute("data-state", state);
  }
  function showError(msg: string): void {
    errMsg.textContent = msg;
    setState("error");
  }

  return {
    async openFile(entryVal: unknown): Promise<void> {
      const entry = entryVal as { path?: string } | null;
      if (!entry?.path) return;
      await launchVfsCart(entry);
    },
    teardown(): void {
      stopCart();
      if (diskPrefixDispose) {
        diskPrefixDispose();
        diskPrefixDispose = null;
      }
      diskPrefixEl = null;
    },
  };
}
