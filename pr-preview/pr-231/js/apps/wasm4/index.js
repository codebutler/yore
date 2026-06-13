// WASM-4 — the open-source fantasy console (wasm4.org, ISC license).
// Shows a searchable 143-game catalog (vendor/wasm4/catalog.json); clicking
// a game fetches its .wasm from wasm4.org (CORS-enabled, COEP-safe) and
// boots it in the vendored <wasm4-app> Lit web component.
// "Open from Files" loads any .wasm from the VFS instead.
//
// Shadow DOM notes:
//  - <wasm4-app> is a Lit custom element that mounts its own shadow
//    root; its canvas is inside that inner shadow. Keys are captured
//    via window listeners while the element is connected to the DOM.
//  - The element is appended/removed to control when the runtime runs
//    and when global key listeners are active.

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { loadTemplate } from "../../template-loader.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { readBlob } from "../../vfs/index.js";
import { pickPath } from "../../file-picker.js";

// wasm4.js is a classic IIFE loaded once into the page; loading twice
// would re-register the custom element and throw.
let scriptLoadPromise = null;

function loadRuntime() {
  return (scriptLoadPromise ??= new Promise((resolve, reject) => {
    // Inject wasm4-font into the document so it's available inside shadow roots.
    // wasm4.css also has an html,body reset we don't want, so fetch and extract
    // only the @font-face rule.
    fetch("vendor/wasm4/wasm4.css")
      .then((r) => r.text())
      .then((css) => {
        const match = css.match(/@font-face\{[^}]+\}/);
        if (match && !document.getElementById("wasm4-font-face")) {
          const style = document.createElement("style");
          style.id = "wasm4-font-face";
          style.textContent = match[0];
          document.head.appendChild(style);
        }
      })
      .catch(() => {});

    const s = document.createElement("script");
    s.src = "vendor/wasm4/wasm4.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("Could not load vendor/wasm4/wasm4.js"));
    document.head.appendChild(s);
  }));
}

// Bundled catalog JSON (same-origin, available offline).
let catalogPromise = null;
function loadCatalog() {
  return (catalogPromise ??= fetch("vendor/wasm4/catalog.json")
    .then((r) => r.json())
    .catch(() => []));
}

export function create() {
  // Shadow root reference, set once in the setup callback.
  let root = null;

  // ── Window setup ──────────────────────────────────────────────────
  function ensureWindow() {
    return mountWindow({
      app: "wasm4",
      title: "WASM-4",
      singleton: true,
      // Lock body to 1:1 so the 160×160 canvas fills it uniformly.
      // 3× native (480×480 body) + cb-window chrome (2px borders, 21px titlebar).
      aspectBody: "1/1",
      width: 484,
      height: 505,
      minWidth: 164,
      minHeight: 185,
      isolated: true,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/wasm4/template.html", "tpl-wasm4"),
      setup(w, r) {
        root = r;

        // Search input filters the catalog list
        const searchEl = r.querySelector(".w4-search");
        searchEl?.addEventListener("input", () => filterCatalog(r, searchEl.value));

        // Toolbar "Open from Files" — loads a .wasm from the VFS
        r.querySelector(".w4-toolbar")?.addEventListener("toolbar-action", async (e) => {
          if (e.detail.act !== "open") return;
          const entry = await pickPath({ title: "Open WASM-4 Cart" });
          if (!entry) return;
          launchVfsCart(r, entry);
        });

        // Back-to-launcher and error-back buttons
        r.querySelector(".w4-back-btn")?.addEventListener("click", () => stopCart(r));
        r.querySelector(".w4-err-back-btn")?.addEventListener("click", () => stopCart(r));

        // Populate catalog asynchronously
        populateCatalog(r);
      },
    });
  }

  // ── Catalog population ────────────────────────────────────────────

  // WASM-4 4-color palette (looped across tiles for visual variety)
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

  async function populateCatalog(r) {
    const catalog = await loadCatalog();
    const grid = r.querySelector(".w4-catalog-grid");
    if (!grid || !catalog.length) return;

    for (let i = 0; i < catalog.length; i++) {
      const game = catalog[i];
      const tile = document.createElement("button");
      tile.className = "w4-catalog-tile";
      tile.dataset.label = game.label.toLowerCase();
      tile.style.setProperty("--cart-color", CART_COLORS[i % CART_COLORS.length]);

      const thumb = document.createElement("span");
      thumb.className = "w4-tile-thumb";
      const img = document.createElement("img");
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

      const label = document.createElement("span");
      label.className = "w4-tile-label";
      label.textContent = game.label;
      tile.appendChild(label);

      tile.addEventListener("click", () => launchOnlineCart(r, game));
      grid.appendChild(tile);
    }

    // Invisible spacers absorb flex-grow on the last row so those tiles
    // keep the same width as the rest instead of stretching.
    for (let i = 0; i < 8; i++) {
      const spacer = document.createElement("div");
      spacer.className = "w4-catalog-spacer";
      grid.appendChild(spacer);
    }
  }

  function filterCatalog(r, query) {
    const q = query.toLowerCase().trim();
    const tiles = r.querySelectorAll(".w4-catalog-tile");
    for (const tile of tiles) {
      tile.hidden = q ? !tile.dataset.label.includes(q) : false;
    }
  }

  // ── Cart loading ──────────────────────────────────────────────────
  async function launchOnlineCart(r, game) {
    setState(r, "loading");
    r.querySelector(".w4-loading-msg").textContent = `Downloading ${game.label}…`;
    try {
      const url = `https://wasm4.org/carts/${game.slug}.wasm`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      await startCart(r, bytes, `wasm4-${game.slug}`);
    } catch (err) {
      console.error("[wasm4] online cart load failed", err);
      showError(r, `Could not load "${game.label}": ${err.message}`);
    } finally {
      const msgEl = r.querySelector(".w4-loading-msg");
      if (msgEl) msgEl.textContent = "Loading…";
    }
  }

  async function launchVfsCart(r, entry) {
    setState(r, "loading");
    try {
      const blob = await readBlob(entry.path);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const name = (entry.origName ?? entry.name ?? "cart").replace(/\.wasm$/i, "");
      await startCart(r, bytes, `wasm4-${name}`);
    } catch (err) {
      console.error("[wasm4] vfs cart load failed", err);
      showError(r, err.message);
    }
  }

  async function startCart(r, bytes, diskName) {
    // Load the runtime bundle (idempotent — only happens once per page load)
    await loadRuntime();
    await customElements.whenDefined("wasm4-app");

    // Set the disk-prefix element in the main document so the <wasm4-app>
    // component reads the right localStorage key when it connects.
    // (document.getElementById cannot pierce shadow roots, so this must
    // live in the main document.)
    let prefixEl = document.getElementById("wasm4-disk-prefix");
    if (!prefixEl) {
      prefixEl = document.createElement("div");
      prefixEl.id = "wasm4-disk-prefix";
      prefixEl.hidden = true;
      document.body.appendChild(prefixEl);
    }
    prefixEl.textContent = diskName;

    // Remove any previously running <wasm4-app> (disconnects its listeners)
    const player = r.querySelector(".w4-player");
    player.querySelector("wasm4-app")?.remove();

    // Intercept window.fetch so <wasm4-app>'s initial "cart.wasm" boot
    // fetch returns our bytes directly — avoiding a 404 unhandled rejection
    // that would trigger the desktop BSOD handler.
    const origFetch = window.fetch;
    window.fetch = (url, ...args) => {
      if (typeof url === "string" && url.endsWith("cart.wasm")) {
        return Promise.resolve(
          new Response(bytes, { status: 200, headers: { "content-type": "application/wasm" } }),
        );
      }
      return origFetch.call(window, url, ...args);
    };

    // Mount a fresh <wasm4-app> — connectedCallback triggers boot, which
    // calls fetch("cart.wasm") and gets our bytes via the interceptor above.
    const appEl = document.createElement("wasm4-app");
    player.insertBefore(appEl, player.firstChild);

    // Wait for the runtime to initialize and load the cart (WebGL, AudioWorklet,
    // wasm instantiation). Restore fetch once the boot fetch has been served.
    await new Promise((res) => setTimeout(res, 600));
    window.fetch = origFetch;

    setState(r, "playing");
  }

  function stopCart(r) {
    // Remove <wasm4-app> — disconnects window keyboard listeners
    r.querySelector(".w4-player wasm4-app")?.remove();
    setState(r, "picker");
  }

  // ── State helpers ─────────────────────────────────────────────────
  function setState(r, state) {
    r.querySelector(".w4-stage").dataset.state = state;
  }

  function showError(r, msg) {
    r.querySelector(".w4-errmsg").textContent = msg;
    setState(r, "error");
  }

  // ── App factory interface ─────────────────────────────────────────
  function win() {
    return getSingletonWindow("wasm4");
  }
  function isVisible() {
    const w = win();
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show() {
    const w = await ensureWindow();
    showWindowGroup(w);
  }

  function hide() {
    const w = win();
    if (w) hideWindowGroup(w);
  }

  async function openFile(entry) {
    if (!entry?.path) return;
    const w = await ensureWindow();
    showWindowGroup(w);
    if (root) launchVfsCart(root, entry);
  }

  async function onQuit() {
    if (root) stopCart(root);
    document.getElementById("wasm4-disk-prefix")?.remove();
  }

  return { show, hide, isVisible, openFile, onQuit };
}
