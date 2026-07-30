// wasm4-window.ts — the DOM-owning driver for WASM-4. The toolkit view (view.ts)
// builds the host and hands it here via `.hostEl()`; everything that genuinely
// needs DOM — the searchable catalog grid, the <wasm4-app> player, the loading /
// error overlays, the runtime <script> injection, the disk-prefix element, and
// the boot fetch interceptor — lives here. Same seam as cam/cam-window.ts +
// machines/screen-host: a typed `.ts` driver reached from index.ts. DOM-typed:
// checked with the real `dom` lib by tsconfig.drivers.json (whose `files` list
// also exempts it from the no-DOM gate), zero `any` — the `.hostEl()` element
// is cast once at entry.
//
// Shadow DOM notes:
//  - <wasm4-app> is a Lit custom element that mounts its OWN shadow root; its
//    canvas is inside that inner shadow. Keys are captured via window listeners
//    while the element is connected.
//  - The element is appended/removed to control when the runtime runs and when
//    global key listeners are active. It's not a classic SDL/emscripten glue
//    engine, so it doesn't take the shared emulator slot.

import { readBlob } from "../../vfs/index.ts";
import { pickPath } from "../../file-picker.ts";

// One row of vendor/wasm4/catalog.json.
interface CatalogGame {
  label: string;
  slug: string;
}

// wasm4.js is a classic IIFE loaded once into the page; loading twice would
// re-register the custom element and throw. Module-level because it caches a
// page-lifetime resource (the injected runtime <script>), the legitimate
// immutable-ish exception — same shape as the classic app's scriptLoadPromise.
let scriptLoadPromise: Promise<unknown> | null = null;
function loadRuntime(): Promise<unknown> {
  return (scriptLoadPromise ??= new Promise((resolve, reject) => {
    const doc = document;
    // Inject wasm4-font into the document so it's available inside shadow roots.
    // wasm4.css also has an html,body reset we don't want, so fetch and extract
    // only the @font-face rule.
    fetch("vendor/wasm4/wasm4.css")
      .then((r) => r.text())
      .then((css: string) => {
        const match = css.match(/@font-face\{[^}]+\}/);
        if (match && !doc.getElementById("wasm4-font-face")) {
          const style = doc.createElement("style");
          style.id = "wasm4-font-face";
          style.textContent = match[0];
          doc.head.appendChild(style);
        }
      })
      .catch(() => {});

    const s = doc.createElement("script");
    s.src = "vendor/wasm4/wasm4.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("Could not load vendor/wasm4/wasm4.js"));
    doc.head.appendChild(s);
  }));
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

// The classic template.html stage, verbatim (data-state: picker|loading|playing|error).
const STAGE_HTML = `
  <div class="w4-stage" data-state="picker">
    <div class="w4-picker">
      <yore-toolbar class="w4-toolbar">
        <input class="w4-search" type="search" placeholder="Search 143 games…" aria-label="Search games">
        <button type="button" class="yore-toolbar-btn w4-open-btn" data-act="open">
          <span class="px-icon px-folder"></span>
          Open from Files…
        </button>
      </yore-toolbar>
      <div class="w4-catalog-grid"></div>
    </div>
    <div class="w4-player">
      <button class="w4-back-btn" tabindex="-1" title="Back to launcher">
        <span class="px-icon px-chevron-left"></span>
        Launcher
      </button>
    </div>
    <div class="w4-loading-overlay" aria-live="polite">
      <span class="px-icon px-wasm4 w4-loading-logo"></span>
      <span class="w4-loading-msg">Loading…</span>
    </div>
    <div class="w4-error-overlay">
      <span class="px-icon px-info-box w4-err-icon"></span>
      <p class="w4-errmsg"></p>
      <button class="w4-err-back-btn">Back to Launcher</button>
    </div>
  </div>`;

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

const styledRoots = new WeakSet<Node>();
function ensureStyles(host: HTMLElement): void {
  const root = host.getRootNode() as ShadowRoot | Document | null;
  if (!root || styledRoots.has(root)) return;
  styledRoots.add(root);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STAGE_CSS);
  root.adoptedStyleSheets = [...(root.adoptedStyleSheets || []), sheet];
}

export interface Wasm4Driver {
  openFile(entry: unknown): Promise<void>;
  teardown(): void;
}

export function createWasm4Driver(hostEl: unknown): Wasm4Driver {
  const host = hostEl as HTMLElement;
  const doc = document;
  ensureStyles(host);
  host.innerHTML = STAGE_HTML;

  // ── Wire the picker chrome ────────────────────────────────────────────
  const searchEl = host.querySelector<HTMLInputElement>(".w4-search");
  searchEl?.addEventListener("input", () => filterCatalog(searchEl.value));

  host.querySelector(".w4-toolbar")?.addEventListener("click", (evt: Event) => {
    const target = evt.target as HTMLElement;
    const btn = target.closest<HTMLButtonElement>("button[data-act]");
    if (!btn || btn.disabled) return;
    if (btn.dataset.act !== "open") return;
    void (async () => {
      const entry = await pickPath({ title: "Open WASM-4 Cart" });
      if (!entry) return;
      launchVfsCart(entry);
    })();
  });

  host.querySelector(".w4-back-btn")?.addEventListener("click", () => stopCart());
  host.querySelector(".w4-err-back-btn")?.addEventListener("click", () => stopCart());

  void populateCatalog();

  // ── Catalog population ────────────────────────────────────────────────
  async function populateCatalog(): Promise<void> {
    const catalog = await loadCatalog();
    const grid = host.querySelector<HTMLElement>(".w4-catalog-grid");
    if (!grid || !catalog.length) return;

    for (let i = 0; i < catalog.length; i++) {
      const game = catalog[i];
      const tile = doc.createElement("button");
      tile.className = "w4-catalog-tile";
      tile.dataset.label = game.label.toLowerCase();
      tile.style.setProperty("--cart-color", CART_COLORS[i % CART_COLORS.length]);

      const thumb = doc.createElement("span");
      thumb.className = "w4-tile-thumb";
      const img = doc.createElement("img");
      img.src = `https://wasm4.org/carts/${game.slug}.png`;
      img.alt = "";
      img.loading = "lazy";
      // wasm4.org sends ACAO:* but no CORP header; under COEP require-corp a
      // plain <img> is blocked, so load it in CORS mode via crossOrigin.
      img.crossOrigin = "anonymous";
      // Drop the <img> if the screenshot 404s; the colored thumb box remains.
      img.addEventListener("error", () => img.remove());
      thumb.appendChild(img);
      tile.appendChild(thumb);

      const label = doc.createElement("span");
      label.className = "w4-tile-label";
      label.textContent = game.label;
      tile.appendChild(label);

      tile.addEventListener("click", () => launchOnlineCart(game));
      grid.appendChild(tile);
    }

    // Invisible spacers absorb flex-grow on the last row so those tiles keep the
    // same width as the rest instead of stretching.
    for (let i = 0; i < 8; i++) {
      const spacer = doc.createElement("div");
      spacer.className = "w4-catalog-spacer";
      grid.appendChild(spacer);
    }
  }

  function filterCatalog(query: string): void {
    const q = query.toLowerCase().trim();
    const tiles = host.querySelectorAll<HTMLButtonElement>(".w4-catalog-tile");
    for (const tile of tiles) {
      tile.hidden = q ? !tile.dataset.label!.includes(q) : false;
    }
  }

  // ── Cart loading ──────────────────────────────────────────────────────
  async function launchOnlineCart(game: CatalogGame): Promise<void> {
    setState("loading");
    host.querySelector(".w4-loading-msg")!.textContent = `Downloading ${game.label}…`;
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
      const msgEl = host.querySelector(".w4-loading-msg");
      if (msgEl) msgEl.textContent = "Loading…";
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
    await customElements.whenDefined("wasm4-app");

    // Set the disk-prefix element in the main document so the <wasm4-app>
    // component reads the right localStorage key when it connects.
    // (document.getElementById cannot pierce shadow roots, so this must live in
    // the main document.)
    let prefixEl = doc.getElementById("wasm4-disk-prefix");
    if (!prefixEl) {
      prefixEl = doc.createElement("div");
      prefixEl.id = "wasm4-disk-prefix";
      prefixEl.hidden = true;
      doc.body.appendChild(prefixEl);
    }
    prefixEl.textContent = diskName;

    // Remove any previously running <wasm4-app> (disconnects its listeners).
    const player = host.querySelector(".w4-player")!;
    player.querySelector("wasm4-app")?.remove();

    // Intercept window.fetch so <wasm4-app>'s initial "cart.wasm" boot fetch
    // returns our bytes directly — avoiding a 404 unhandled rejection that would
    // trigger the desktop BSOD handler.
    const origFetch = globalThis.fetch;
    globalThis.fetch = ((url: RequestInfo | URL, ...args: [RequestInit?]) => {
      if (typeof url === "string" && url.endsWith("cart.wasm")) {
        return Promise.resolve(
          new Response(bytes as BodyInit, {
            status: 200,
            headers: { "content-type": "application/wasm" },
          }),
        );
      }
      return origFetch.call(globalThis, url, ...args);
    }) as typeof fetch;

    // Mount a fresh <wasm4-app> — connectedCallback triggers boot, which calls
    // fetch("cart.wasm") and gets our bytes via the interceptor above.
    const appEl = doc.createElement("wasm4-app");
    player.insertBefore(appEl, player.firstChild);

    // Wait for the runtime to initialize and load the cart (WebGL, AudioWorklet,
    // wasm instantiation). Restore fetch once the boot fetch has been served.
    await new Promise((res) => setTimeout(res, 600));
    globalThis.fetch = origFetch;

    setState("playing");
  }

  function stopCart(): void {
    // Remove <wasm4-app> — disconnects window keyboard listeners.
    host.querySelector(".w4-player wasm4-app")?.remove();
    setState("picker");
  }

  // ── State helpers ─────────────────────────────────────────────────────
  function setState(state: string): void {
    host.querySelector<HTMLElement>(".w4-stage")!.dataset.state = state;
  }
  function showError(msg: string): void {
    host.querySelector(".w4-errmsg")!.textContent = msg;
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
      doc.getElementById("wasm4-disk-prefix")?.remove();
    },
  };
}
