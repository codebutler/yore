// pcfn-solid-universal — pcfn function-component backend over a custom
// renderer built with solid-js/universal.
//
// Compared to pcfn-solid-stock/, this module is the load-bearing test of
// the "Solid is portable across backends" story: we don't use
// solid-js/web at all. Instead, createRenderer({...}) accepts ~10 DOM
// callbacks (createElement / setProperty / insertNode / ...) and returns
// our own (render, createElement, insert, setProp, effect, ...) bound to
// those callbacks. The same component code that runs through this
// renderer to commit to DOM today could run through a swapped-in set of
// callbacks to commit to ImGui / canvas / native tomorrow.
//
// API contract (app-facing) is IDENTICAL to pcfn-solid-stock — apps
// importing from either module write the same code.

import { createRenderer, createEffect, onCleanup } from "../../../vendor/solid/solid.mjs";
import { defineWidget, classFor, styleFor } from "../pcfn/widget.js";

import { importCss } from "../../css-import.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { isTextInput } from "../../keyboard.js";

const styleSheet = importCss(import.meta.url, "../pc-ui/style.css");

// ── The renderer ─────────────────────────────────────────────────────
//
// createRenderer accepts host callbacks and returns reactive helpers
// bound to them. Each callback's body is the only place this file
// touches the DOM — swap them out and the rest of the module + every
// app on top of it targets whatever new backend the callbacks describe.

const renderer = createRenderer({
  createElement(tag) {
    return document.createElement(tag);
  },
  createTextNode(value) {
    return /** @type {any} */ (document.createTextNode(String(value ?? "")));
  },
  replaceText(textNode, value) {
    /** @type {any} */ (textNode).data = String(value ?? "");
  },
  setProperty(node, name, value /* , prev */) {
    if (name === "class" || name === "className") {
      if (value == null) node.removeAttribute("class");
      else node.setAttribute("class", String(value));
    } else if (name === "style") {
      if (value == null) node.removeAttribute("style");
      else if (typeof value === "string") node.setAttribute("style", value);
      else Object.assign(node.style, value);
    } else if (name.startsWith("on") && typeof value === "function") {
      // Lowercased event name for the DOM "on*" property hook.
      node[name.toLowerCase()] = value;
    } else if (value === true || value === false) {
      // Boolean attribute (e.g. disabled, hidden, checked).
      if (value) node.setAttribute(name, "");
      else node.removeAttribute(name);
    } else if (value == null) {
      node.removeAttribute(name);
    } else {
      node.setAttribute(name, String(value));
    }
  },
  insertNode(parent, node, anchor) {
    parent.insertBefore(node, anchor ?? null);
  },
  isTextNode(node) {
    return node.nodeType === 3;
  },
  removeNode(parent, node) {
    parent.removeChild(node);
  },
  getParentNode(node) {
    // Solid's universal callbacks expect the same node type round-trips
    // back; DOM types narrow (ChildNode vs HTMLElement) so cast through any.
    return /** @type {any} */ (node.parentNode);
  },
  getFirstChild(node) {
    return /** @type {any} */ (node.firstChild);
  },
  getNextSibling(node) {
    return /** @type {any} */ (node.nextSibling);
  },
});

const { render, effect, insert, setProp, createElement } = renderer;

// ── Local h() bound to OUR renderer ──────────────────────────────────
//
// A tiny hyperscript helper that uses createElement / setProp / insert
// from our renderer. Function-valued non-event props become reactive
// (wrapped in effect()); children pass through `insert` which handles
// reactivity, arrays, nulls, etc.

function h(tag, props, ...children) {
  const node = createElement(tag);

  if (props) {
    for (const [name, value] of Object.entries(props)) {
      if (name === "children" || name === "ref") continue;
      if (typeof value === "function" && !name.startsWith("on")) {
        // Reactive prop: subscribe to value(), update when its deps change.
        effect((prev) => {
          const v = value();
          setProp(node, name, v, prev);
          return v;
        });
      } else {
        setProp(node, name, value);
      }
    }
    if (typeof props.ref === "function") props.ref(node);
  }

  const all = children.length > 0 ? children : (props?.children ?? []);
  for (const c of all) {
    if (c == null) continue;
    insert(node, c);
  }

  return node;
}

// ── Layout ───────────────────────────────────────────────────────────

export const VStack = defineWidget((p) =>
  h(
    "div",
    {
      class: () => classFor(p, "pcui-vstack"),
      style: () => styleFor(p, `gap: ${p.gap ?? 0}px; padding: ${p.padding ?? 0}px`),
    },
    ...(p.children ?? []),
  ),
);

export const HStack = defineWidget((p) =>
  h(
    "div",
    {
      class: () => classFor(p, "pcui-hstack"),
      style: () => styleFor(p, `gap: ${p.gap ?? 0}px; padding: ${p.padding ?? 0}px`),
    },
    ...(p.children ?? []),
  ),
);

export const Grid = defineWidget((p) =>
  h(
    "div",
    {
      class: () => classFor(p, "pcui-grid"),
      style: () =>
        styleFor(p, `grid-template-columns: repeat(${p.cols ?? 1}, 1fr); gap: ${p.gap ?? 0}px`),
    },
    ...(p.children ?? []),
  ),
);

// ── Widgets ──────────────────────────────────────────────────────────

export const Label = defineWidget((p) =>
  h(
    "span",
    {
      class: () => classFor(p, "pcui-label"),
      style: () => styleFor(p),
    },
    p.text,
  ),
);

export const Button = defineWidget((p) =>
  h(
    "button",
    {
      class: () => classFor(p, "pcui-button"),
      style: () => styleFor(p),
      onclick: p.onClick,
    },
    p.label,
  ),
);

export const Canvas = defineWidget((p) =>
  h("canvas", {
    ref: (el) => {
      // After the canvas mounts, run draw inside an effect so any
      // reactive reads it makes auto-subscribe and re-run draw on change.
      createEffect(() => {
        if (el && p.draw) p.draw(el.getContext("2d"));
      });
    },
    width: p.width,
    height: p.height,
  }),
);

// ── Shell hook: useKeyHandler ────────────────────────────────────────

let _activeWin = /** @type {HTMLElement|null} */ (null);

export function useKeyHandler(fn) {
  const w = _activeWin;
  if (!w) return;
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
            // Expose window to shell hooks during component setup.
            _activeWin = w;
            try {
              // OUR render — not solid-js/web's. Drives the same component
              // tree, commits via the renderer callbacks defined above.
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
