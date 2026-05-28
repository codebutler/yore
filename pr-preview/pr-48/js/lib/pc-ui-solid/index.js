// pc-ui-solid — same API as pc-ui-lit, backed by Solid + solid-js/html
// + createMutable (Solid store that allows direct property writes).
//
// Differences from pc-ui-lit under the hood:
//   * body() runs ONCE per app instance (Solid component model). Closures
//     over `state` capture the mutable store; reads inside template
//     thunks (`${() => state.foo}`) are tracked; writes through `state.foo
//     = x` notify only the bindings that read `foo`.
//   * No re-render of the whole body — Solid's fine-grained reactivity
//     updates only the text nodes / attributes that changed.
//
// API contract identical to pc-ui-lit — see that file's header for the
// canonical documentation.

import { html, render, createMutable } from "../../../vendor/solid/solid.mjs";
import { importCss } from "../../css-import.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { isTextInput } from "../../keyboard.js";

const styleSheet = importCss(import.meta.url, "../pc-ui/style.css");

// ── helpers ──────────────────────────────────────────────────────────

// Always return a function — Solid templates make `${fn}` reactive.
function asFn(v) {
  return typeof v === "function" ? v : () => v;
}

function buildClassFn(opts, base) {
  return () => {
    const classes = [base];
    if (opts.variant) classes.push(`${base}--${opts.variant}`);
    if (opts.active != null) {
      const val = typeof opts.active === "function" ? opts.active() : opts.active;
      if (val) classes.push("is-active");
    }
    if (opts.className) classes.push(opts.className);
    return classes.join(" ");
  };
}

function buildStyle(opts, extra) {
  const parts = [];
  if (extra) parts.push(extra);
  if (opts.span) parts.push(`grid-column: span ${opts.span}`);
  if (opts.style) {
    for (const [k, v] of Object.entries(opts.style)) {
      const kebab = k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
      parts.push(`${kebab}: ${v}`);
    }
  }
  return parts.join("; ");
}

// ── Layout ───────────────────────────────────────────────────────────

export function VStack(opts, ...children) {
  const style = buildStyle(opts, `gap: ${opts.gap ?? 0}px; padding: ${opts.padding ?? 0}px`);
  return html`<div class=${buildClassFn(opts, "pcui-vstack")} style=${style}>${children}</div>`;
}

export function HStack(opts, ...children) {
  const style = buildStyle(opts, `gap: ${opts.gap ?? 0}px; padding: ${opts.padding ?? 0}px`);
  return html`<div class=${buildClassFn(opts, "pcui-hstack")} style=${style}>${children}</div>`;
}

export function Grid(opts, ...children) {
  const cols = opts.cols ?? 1;
  const style = buildStyle(
    opts,
    `grid-template-columns: repeat(${cols}, 1fr); gap: ${opts.gap ?? 0}px`,
  );
  return html`<div class=${buildClassFn(opts, "pcui-grid")} style=${style}>${children}</div>`;
}

// ── Widgets ──────────────────────────────────────────────────────────

export function Label(text, opts = {}) {
  return html`<span class=${buildClassFn(opts, "pcui-label")} style=${buildStyle(opts, "")}
    >${asFn(text)}</span
  >`;
}

export function Button(label, opts = {}) {
  return html`<button
    class=${buildClassFn(opts, "pcui-button")}
    style=${buildStyle(opts, "")}
    onclick=${opts.onClick}
  >
    ${asFn(label)}
  </button>`;
}

// ── defineApp ────────────────────────────────────────────────────────

export function defineApp(cfg) {
  return {
    create() {
      let win = /** @type {HTMLElement|null} */ (null);
      let container = /** @type {HTMLElement|null} */ (null);
      let disposeSolid = /** @type {(() => void)|null} */ (null);
      let appState = /** @type {any} */ (null);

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
            // Render in setup (after win is captured) so keyboard handler
            // wiring + the body share the same lifecycle moment.
            disposeSolid = render(() => {
              appState = createMutable(cfg.init ? cfg.init() : {});
              return cfg.body(appState);
            }, container);
            if (cfg.keyboard) {
              w.setKeyHandler((e) => {
                if (isTextInput(e)) return false;
                return cfg.keyboard(e, appState) === true;
              });
            }
          },
        });
        showWindowGroup(win);
      }

      function hide() {
        if (win) hideWindowGroup(win);
      }

      function onQuit() {
        // dispose runs all onCleanup callbacks within Solid's tree.
        if (disposeSolid) disposeSolid();
        disposeSolid = null;
        win = null;
        container = null;
        appState = null;
      }

      return { show, hide, isVisible, onQuit };
    },
  };
}
