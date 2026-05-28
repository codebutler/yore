// pcfn-solid-stock — pcfn function-component backend over Solid's stock
// DOM renderer (solid-js/web).
//
// API contract (app-facing):
//   defineApp({ id, title, size, noResize?, component })  →  { create }
//   component()       a Solid function component. Runs ONCE per app
//                     instance; state, effects, and shell-hooks all live
//                     inside it.
//
// Shell hooks (called inside the component, with closure access to state):
//   useKeyHandler(fn) — register a keyboard handler scoped to the app's
//                       lifetime. fn receives the KeyboardEvent; return
//                       true if handled. The window's prior handler is
//                       restored on unmount.
//
// Widgets (props-only — see js/lib/pcfn/widget.js):
//   VStack({ gap?, padding?, children })
//   HStack({ gap?, padding?, children })
//   Grid({ cols, gap?, children })
//   Label({ text|()=>text, variant?, style?, className? })
//   Button({ label|()=>label, variant?, active?|()=>active, span?, onClick, ... })
//   Canvas({ width, height, draw: (ctx) => void })   — draw is reactive

import { html, render, createEffect, onCleanup } from "../../../vendor/solid/solid.mjs";
import { defineWidget, classFor, styleFor } from "../pcfn/widget.js";

import { importCss } from "../../css-import.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { isTextInput } from "../../keyboard.js";

const styleSheet = importCss(import.meta.url, "../pc-ui/style.css");

// ── Layout ───────────────────────────────────────────────────────────

export const VStack = defineWidget(
  (p) =>
    html`<div
      class=${() => classFor(p, "pcui-vstack")}
      style=${() => styleFor(p, `gap: ${p.gap ?? 0}px; padding: ${p.padding ?? 0}px`)}
    >
      ${p.children}
    </div>`,
);

export const HStack = defineWidget(
  (p) =>
    html`<div
      class=${() => classFor(p, "pcui-hstack")}
      style=${() => styleFor(p, `gap: ${p.gap ?? 0}px; padding: ${p.padding ?? 0}px`)}
    >
      ${p.children}
    </div>`,
);

export const Grid = defineWidget(
  (p) =>
    html`<div
      class=${() => classFor(p, "pcui-grid")}
      style=${() =>
        styleFor(p, `grid-template-columns: repeat(${p.cols ?? 1}, 1fr); gap: ${p.gap ?? 0}px`)}
    >
      ${p.children}
    </div>`,
);

// ── Widgets ──────────────────────────────────────────────────────────

export const Label = defineWidget(
  (p) =>
    html`<span class=${() => classFor(p, "pcui-label")} style=${() => styleFor(p)}
      >${p.text}</span
    >`,
);

export const Button = defineWidget(
  (p) =>
    html`<button
      class=${() => classFor(p, "pcui-button")}
      style=${() => styleFor(p)}
      onclick=${p.onClick}
    >
      ${p.label}
    </button>`,
);

export const Canvas = defineWidget(
  (p) =>
    html`<canvas
      ref=${(el) => {
        // Reactive draw — re-runs when any signal `draw` reads changes.
        createEffect(() => {
          if (el && p.draw) p.draw(el.getContext("2d"));
        });
      }}
      width=${p.width}
      height=${p.height}
    ></canvas>`,
);

// ── Shell hook: useKeyHandler ────────────────────────────────────────
//
// `_activeWin` is set by defineApp's setup() while the component
// function is executing, then cleared. useKeyHandler reads it during
// the component's single setup pass and registers a window-key handler
// with cleanup tied to the Solid reactive root.

let _activeWin = /** @type {HTMLElement|null} */ (null);

export function useKeyHandler(fn) {
  const w = _activeWin;
  if (!w) return; // Called outside an app setup; no-op.
  const wrapped = (e) => {
    if (isTextInput(e)) return false;
    return fn(e) === true;
  };
  /** @type {any} */ (w).setKeyHandler(wrapped);
  onCleanup(() => {
    if (/** @type {any} */ (w).setKeyHandler) /** @type {any} */ (w).setKeyHandler(null);
  });
}

// ── App lifecycle ────────────────────────────────────────────────────

export function defineApp(cfg) {
  return {
    create() {
      let win = /** @type {HTMLElement|null} */ (null);
      let container = /** @type {HTMLElement|null} */ (null);
      let dispose = /** @type {(() => void)|null} */ (null);

      function isVisible() {
        return !!(win && win.isConnected && !win.classList.contains("minimized"));
      }

      async function show() {
        await mountWindow({
          app: cfg.id,
          title: cfg.title,
          singleton: true,
          minimized: true,
          noResize: cfg.noResize ?? true,
          noMaximize: cfg.noMaximize ?? true,
          utility: cfg.utility,
          minWidth: cfg.minWidth,
          minHeight: cfg.minHeight,
          isolated: true,
          width: cfg.size?.[0],
          height: cfg.size?.[1],
          styles: [styleSheet],
          body: () => {
            container = document.createElement("div");
            container.classList.add("pcui-app-body");
            return container;
          },
          setup: (w) => {
            win = w;
            // Expose the window to shell hooks for the component's setup.
            _activeWin = w;
            try {
              dispose = render(() => cfg.component(), container);
            } finally {
              _activeWin = null;
            }
          },
        });
        showWindowGroup(win);
      }

      function hide() {
        if (win) hideWindowGroup(win);
      }

      function onQuit() {
        if (dispose) dispose();
        dispose = null;
        win = null;
        container = null;
      }

      return { show, hide, isVisible, onQuit };
    },
  };
}
