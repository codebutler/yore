import type { Wasm4ConsoleState } from "../renderer/wasm4-console-contract.ts";
// Renderer-private native realization for the retained WASM-4 console. The
// app owns catalog policy and UI; this adapter owns the vendored
// custom element, script/CSS injection, disk-prefix node, boot
// fetch interception, and native teardown.
//
// Shadow DOM notes:
//  - <wasm4-app> is a Lit custom element that mounts its OWN shadow root; its
//    canvas is inside that inner shadow. Keys are captured via window
//    listeners while the element is connected.
//  - The element is appended/removed to control when the runtime runs and
//    when global key listeners are active. It's not a classic SDL/emscripten
//    glue engine, so it doesn't take the shared emulator slot.

import {
  mountToDocumentBody,
  whenElementDefined,
  type Dispose,
  adoptElementWhenRooted,
} from "../renderer/dom/dom.ts";
import {
  loadClassicScript,
  adoptDocumentCss,
  serveBootFetch,
} from "../renderer/dom/engine-host.ts";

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

export interface Wasm4ConsoleCallbacks {
  readonly onState: (state: Wasm4ConsoleState) => void;
}

export interface Wasm4ConsoleSurface {
  openCart(bytes: Uint8Array, diskName: string): Promise<void>;
  stop(): void;
  dispose(): void;
}

export function createWasm4ConsoleSurface(
  host: HTMLElement,
  callbacks: Wasm4ConsoleCallbacks,
): Wasm4ConsoleSurface {
  let disposed = false;
  let generation = 0;
  let restoreBootFetch: (() => void) | null = null;
  const stage = document.createElement("div");
  stage.className = "w4-player";
  adoptElementWhenRooted(
    stage,
    `.w4-player { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: #1a1c2c; }
wasm4-app { display: block; width: min(100%, 100vh); height: min(100%, 100vh); max-width: 100%; max-height: 100%; aspect-ratio: 1; image-rendering: pixelated; image-rendering: crisp-edges; }`,
  );
  host.append(stage);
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

  async function startCart(bytes: Uint8Array, diskName: string): Promise<void> {
    if (disposed) return;
    stopCart();
    const current = generation;
    callbacks.onState({ phase: "loading" });
    // Load the runtime bundle (idempotent — only happens once per page load).
    await loadRuntime();
    await whenElementDefined("wasm4-app");
    if (disposed || current !== generation) return;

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

    restoreBootFetch = restoreFetch;

    // Mount a fresh <wasm4-app> — connectedCallback triggers boot, which calls
    // fetch("cart.wasm") and gets our bytes via the interceptor above.
    const appEl = document.createElement("wasm4-app");
    stage.append(appEl);
    currentAppEl = appEl;

    // Wait for the runtime to initialize and load the cart (WebGL, AudioWorklet,
    // wasm instantiation). Restore fetch once the boot fetch has been served.
    await new Promise((res) => setTimeout(res, 600));
    if (disposed || current !== generation) return;
    restoreFetch();
    restoreBootFetch = null;
    callbacks.onState({ phase: "playing" });
  }

  function stopCart(): void {
    generation++;
    restoreBootFetch?.();
    restoreBootFetch = null;
    // Remove <wasm4-app> — disconnects window keyboard listeners.
    if (currentAppEl) {
      currentAppEl.remove();
      currentAppEl = null;
    }
    if (!disposed) callbacks.onState({ phase: "idle" });
  }

  return {
    async openCart(bytes, diskName) {
      const current = generation + 1;
      try {
        await startCart(bytes, diskName);
      } catch (error) {
        if (!disposed && generation === current) {
          stopCart();
          callbacks.onState({
            phase: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    },
    stop: stopCart,
    dispose() {
      if (disposed) return;
      disposed = true;
      stopCart();
      diskPrefixDispose?.();
      diskPrefixDispose = null;
      diskPrefixEl = null;
      stage.remove();
    },
  };
}
