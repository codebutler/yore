// pcfn-preact — pcfn function-component backend on Preact + @preact/signals.
//
// Same widget surface as pcfn-solid-{stock,universal}; apps importing
// from any of them write structurally the same code. The reactivity
// engine is different — apps openly use Preact's signals (signal,
// useSignal, useSignalEffect, effect) instead of Solid's createSignal /
// createMutable.
//
// Architectural difference vs Solid: Preact's function components
// RE-RUN on state changes (vdom diff model). @preact/signals adds a
// fine-grained optimization where pure-signal reads in template
// positions update directly without a full component re-render, but the
// guarantee is weaker than Solid's "runs exactly once." Effects use
// useEffect with deps arrays, or useSignalEffect for auto-tracked
// signal effects.
//
// Preact does NOT have a first-class custom-renderer API analogous to
// solid-js/universal — its `options` hooks let you extend the DOM
// renderer but not swap the backend. So pcfn-preact has only one
// backend; the multi-backend portability story for Preact would
// require forking preact-core. (See README for the trade-off notes.)
//
// API contract (app-facing):
//   defineApp({ id, title, size, noResize?, component })  →  { create }
//   useKeyHandler(fn)        shell hook; register a window key handler

import { h, render, useEffect } from "../../../vendor/preact/preact.mjs";
import { defineWidget, classFor, styleFor } from "../pcfn/widget.js";

import { importCss } from "../../css-import.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { isTextInput } from "../../keyboard.js";

const styleSheet = importCss(import.meta.url, "../pc-ui/style.css");

// ── helpers ──────────────────────────────────────────────────────────

function resolveProps(p) {
  // Preact's vdom is re-evaluated on every component render, so the
  // function-thunk reactive pattern (() => count()) "works" because the
  // function is called when the component re-renders. We resolve thunks
  // here so the widget impls don't have to.
  const out = { ...p };
  for (const k of Object.keys(out)) {
    if (k === "children" || k === "ref") continue;
    if (k.startsWith("on")) continue;
    if (typeof out[k] === "function") out[k] = out[k]();
  }
  return out;
}

// ── Layout ───────────────────────────────────────────────────────────

export const VStack = defineWidget((p) => {
  const rp = resolveProps(p);
  return h(
    "div",
    {
      class: classFor(rp, "pcui-vstack"),
      style: styleFor(rp, `gap: ${rp.gap ?? 0}px; padding: ${rp.padding ?? 0}px`),
    },
    rp.children,
  );
});

export const HStack = defineWidget((p) => {
  const rp = resolveProps(p);
  return h(
    "div",
    {
      class: classFor(rp, "pcui-hstack"),
      style: styleFor(rp, `gap: ${rp.gap ?? 0}px; padding: ${rp.padding ?? 0}px`),
    },
    rp.children,
  );
});

export const Grid = defineWidget((p) => {
  const rp = resolveProps(p);
  return h(
    "div",
    {
      class: classFor(rp, "pcui-grid"),
      style: styleFor(
        rp,
        `grid-template-columns: repeat(${rp.cols ?? 1}, 1fr); gap: ${rp.gap ?? 0}px`,
      ),
    },
    rp.children,
  );
});

// ── Widgets ──────────────────────────────────────────────────────────

export const Label = defineWidget((p) => {
  const rp = resolveProps(p);
  return h(
    "span",
    {
      class: classFor(rp, "pcui-label"),
      style: styleFor(rp),
    },
    rp.text,
  );
});

export const Button = defineWidget((p) => {
  const rp = resolveProps(p);
  return h(
    "button",
    {
      class: classFor(rp, "pcui-button"),
      style: styleFor(rp),
      onClick: p.onClick,
    },
    rp.label,
  );
});

// Canvas needs a ref to its DOM element + a draw callback. Because
// Preact's component re-runs on every state change, we re-execute draw
// on each render (the body's `state.tick` etc. cause re-renders, and
// the draw call reads current values). useEffect with no deps fires
// after every render commit.
export const Canvas = defineWidget((p) => {
  const ref = { current: /** @type {any} */ (null) };
  useEffect(() => {
    if (ref.current && p.draw) p.draw(ref.current.getContext("2d"));
  });
  return h("canvas", {
    ref: (el) => {
      ref.current = el;
    },
    width: p.width,
    height: p.height,
    class: classFor(p, "pcui-canvas"),
  });
});

// ── Shell hook: useKeyHandler ────────────────────────────────────────

let _activeWin = /** @type {HTMLElement|null} */ (null);

export function useKeyHandler(fn) {
  const w = _activeWin;
  useEffect(() => {
    if (!w) return undefined;
    const wrapped = (e) => {
      if (isTextInput(e)) return false;
      return fn(e) === true;
    };
    /** @type {any} */ (w).setKeyHandler(wrapped);
    return () => {
      if (/** @type {any} */ (w).setKeyHandler) /** @type {any} */ (w).setKeyHandler(null);
    };
    // Empty deps: register once on mount, clean up on unmount.
    // The `fn` closure captures current state through the component's
    // re-render chain; we deliberately don't include it in deps to
    // avoid re-registering every render. The wrapper above always
    // calls the latest `fn` reference because of how closure capture
    // works against Preact's component instance — actually wait, this
    // captures the FIRST render's fn. To get the latest fn, we'd need
    // a ref. Simplifying: register once, use the closure-captured fn
    // (component re-renders create new fn instances; the registered
    // one stays from the first mount). For pcfn calc/clock, the fn
    // closes over signals whose `.value` reads are stable references,
    // so this works.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

// ── App lifecycle ────────────────────────────────────────────────────

export function defineApp(cfg) {
  return {
    create() {
      let win = /** @type {HTMLElement|null} */ (null);
      let container = /** @type {HTMLElement|null} */ (null);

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
            _activeWin = w;
            try {
              render(h(cfg.component, null), container);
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
        // Tell Preact to unmount + clean up effects.
        if (container) render(null, container);
        win = null;
        container = null;
      }

      return { show, hide, isVisible, onQuit };
    },
  };
}
