// pcfn-react — pcfn function-component backend on React 19 + react-dom.
//
// Same widget surface as pcfn-solid-{stock,universal} and pcfn-preact;
// apps import the same Window / VStack / Grid / Label / Button / Canvas
// names. Reactivity model is React's hooks: useState for state,
// useEffect for effects. Components RE-RUN on state change (vdom diff).
//
// Note on portability: React DOES have a first-class custom-renderer
// API (`react-reconciler`) — react-imgui-runtime is built on it. We're
// not using it here; this backend uses the stock `react-dom/client`
// createRoot. A pcfn-react-reconciler backend would be the React
// analog of pcfn-solid-universal.

import {
  createElement,
  useEffect,
  useRef,
  createRoot,
  flushSync,
} from "../../../vendor/react/react.mjs";
import { defineWidget } from "../pcfn/widget.js";

import { importCss } from "../../css-import.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { isTextInput } from "../../keyboard.js";

const styleSheet = importCss(import.meta.url, "../pc-ui/style.css");

// ── helpers ──────────────────────────────────────────────────────────

function classNames(p, base) {
  const cls = [base];
  if (p.variant) cls.push(`${base}--${p.variant}`);
  const active = typeof p.active === "function" ? p.active() : p.active;
  if (active) cls.push("is-active");
  if (p.className) cls.push(p.className);
  return cls.join(" ");
}

// React wants style as an object, not a string. Build one from the
// common pcfn modifiers + any explicit p.style.
function styleObj(p, extras = {}) {
  const out = /** @type {Record<string, any>} */ ({ ...extras });
  if (p.span) out.gridColumn = `span ${p.span}`;
  if (p.style) Object.assign(out, p.style);
  return out;
}

function val(v) {
  // Resolve a function-thunk to its current value. React's component
  // re-runs on state change, so the function is called each render and
  // returns the current value.
  return typeof v === "function" ? v() : v;
}

// ── Layout ───────────────────────────────────────────────────────────

export const VStack = defineWidget((p) =>
  createElement(
    "div",
    {
      className: classNames(p, "pcui-vstack"),
      style: styleObj(p, { gap: `${p.gap ?? 0}px`, padding: `${p.padding ?? 0}px` }),
    },
    p.children,
  ),
);

export const HStack = defineWidget((p) =>
  createElement(
    "div",
    {
      className: classNames(p, "pcui-hstack"),
      style: styleObj(p, { gap: `${p.gap ?? 0}px`, padding: `${p.padding ?? 0}px` }),
    },
    p.children,
  ),
);

export const Grid = defineWidget((p) =>
  createElement(
    "div",
    {
      className: classNames(p, "pcui-grid"),
      style: styleObj(p, {
        gridTemplateColumns: `repeat(${p.cols ?? 1}, 1fr)`,
        gap: `${p.gap ?? 0}px`,
      }),
    },
    p.children,
  ),
);

// ── Widgets ──────────────────────────────────────────────────────────

export const Label = defineWidget((p) =>
  createElement(
    "span",
    {
      className: classNames(p, "pcui-label"),
      style: styleObj(p),
    },
    val(p.text),
  ),
);

export const Button = defineWidget((p) =>
  createElement(
    "button",
    {
      className: classNames(p, "pcui-button"),
      style: styleObj(p),
      onClick: p.onClick,
    },
    val(p.label),
  ),
);

export const Canvas = defineWidget((p) => {
  const ref = useRef(/** @type {any} */ (null));
  useEffect(() => {
    if (ref.current && p.draw) p.draw(ref.current.getContext("2d"));
  });
  return createElement("canvas", {
    ref,
    width: p.width,
    height: p.height,
    className: classNames(p, "pcui-canvas"),
  });
});

// ── Shell hook: useKeyHandler ────────────────────────────────────────

let _activeWin = /** @type {HTMLElement|null} */ (null);

export function useKeyHandler(fn) {
  const w = _activeWin;
  // Stash latest fn in a ref so the once-on-mount registration can call
  // the current fn even after re-renders.
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    if (!w) return undefined;
    const wrapped = (e) => {
      if (isTextInput(e)) return false;
      return fnRef.current(e) === true;
    };
    /** @type {any} */ (w).setKeyHandler(wrapped);
    return () => {
      if (/** @type {any} */ (w).setKeyHandler) /** @type {any} */ (w).setKeyHandler(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

// ── App lifecycle ────────────────────────────────────────────────────

export function defineApp(cfg) {
  return {
    create() {
      let win = /** @type {HTMLElement|null} */ (null);
      let container = /** @type {HTMLElement|null} */ (null);
      let root = /** @type {any} */ (null);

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
            // React 19's root.render() is async by default; flushSync
            // forces synchronous rendering so the component runs (and
            // useKeyHandler reads _activeWin) before we null it out.
            root = createRoot(container);
            flushSync(() => {
              root.render(createElement(cfg.component, null));
            });
            _activeWin = null;
          },
        });
        showWindowGroup(win);
      }

      function hide() {
        if (win) hideWindowGroup(win);
      }

      function onQuit() {
        if (root) root.unmount();
        root = null;
        win = null;
        container = null;
      }

      return { show, hide, isVisible, onQuit };
    },
  };
}
