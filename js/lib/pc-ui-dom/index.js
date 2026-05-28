// pc-ui-dom — the DOM-targeting backend for pc-ui (the comprehensive
// widget framework described in docs/pc-ui-plan.md).
//
// Architecture summary (see the plan for full detail):
//   * Apps program against pc-ui widgets (props-only call shape).
//   * Apps openly use Solid for state + effects (createMutable,
//     createSignal, onMount, onCleanup, createEffect).
//   * pc-ui-dom is ONE renderer; future pc-ui-{native,canvas,imgui}
//     siblings will expose the same widget surface via different
//     solid-js/universal callback sets.
//   * Widgets bring their own styles (../pc-ui-dom/style.css adopted
//     into each app's cb-body shadow). variants are the primary way
//     to alter visuals; className/style are escape hatches kept but
//     discouraged (see plan §"Escape hatches").
//   * Single component function per app; lifecycle + shell-integration
//     via hooks called inside the component (useKeyHandler, …).
//
// This POC implementation covers the widget subset needed by calc + clock
// (calc-pcui, clock-pcui). The catalog grows by adding widgets to this
// file (and eventually splitting into modules) — each addition should
// be implementable in any future non-DOM backend with the same prop
// shape and semantics.

import { createRenderer, createEffect, onCleanup } from "../../../vendor/solid/solid.mjs";
import { importCss } from "../../css-import.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { isTextInput } from "../../keyboard.js";

const styleSheet = importCss(import.meta.url, "./style.css");

// ── defineWidget: props normalization (shared across all backends) ───
//
// Apps call widgets two ways — both compile to the same props object
// when JSX is added later:
//
//   Direct:        VStack({ gap: 8 }, child1, child2)
//                  Button({ label: "OK", onClick: fn })
//
//   Via JSX:       <VStack gap={8}><Child1/><Child2/></VStack>
//                  <Button label="OK" onClick={fn} />
//
// defineWidget normalizes varargs children into props.children, and
// arrayifies a JSX-style single-child scalar. Widget impls (Label,
// Button, VStack, …) get a single props object.

export function defineWidget(impl) {
  return function widget(props, ...rest) {
    let p = props || {};
    if (rest.length > 0) {
      p = { ...p, children: rest };
    } else if (p.children != null && !Array.isArray(p.children)) {
      p = { ...p, children: [p.children] };
    }
    return impl(p);
  };
}

// ── Style helpers (variant + escape-hatch glue) ──────────────────────

function classNameFor(p, base) {
  const cls = [base];
  if (p.variant) cls.push(`${base}--${p.variant}`);
  const active = typeof p.active === "function" ? p.active() : p.active;
  if (active) cls.push("is-active");
  if (p.className) cls.push(p.className); // escape hatch
  return cls.join(" ");
}

function styleStr(p, extra) {
  const parts = [];
  if (extra) parts.push(extra);
  if (p.span) parts.push(`grid-column: span ${p.span}`);
  if (p.style) {
    // escape hatch — apps SHOULD use variants; this is for the rare
    // case the variant doesn't exist yet. Lint rule (TBD) warns.
    for (const [k, v] of Object.entries(p.style)) {
      const kebab = k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
      parts.push(`${kebab}: ${v}`);
    }
  }
  return parts.join("; ");
}

// ── The DOM renderer (solid-js/universal) ────────────────────────────
//
// Defining all DOM coupling in one place. Every widget impl below uses
// the helpers returned from createRenderer — createElement / setProp /
// insert / effect — not the DOM directly. Swap these ~12 callbacks to
// target a different backend; widget impls + apps stay unchanged.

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
  setProperty(node, name, value) {
    if (name === "class" || name === "className") {
      if (value == null) node.removeAttribute("class");
      else node.setAttribute("class", String(value));
    } else if (name === "style") {
      if (value == null) node.removeAttribute("style");
      else if (typeof value === "string") node.setAttribute("style", value);
      else Object.assign(node.style, value);
    } else if (name.startsWith("on") && typeof value === "function") {
      node[name.toLowerCase()] = value;
    } else if (value === true || value === false) {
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

// ── h(): tiny hyperscript bound to our renderer ─────────────────────
//
// Used by widget impls. Function-valued non-event props become reactive
// (wrapped in effect); children pass through `insert` which handles
// reactivity, arrays, primitives, nulls.

function h(tag, props, ...children) {
  const node = createElement(tag);

  if (props) {
    for (const [name, value] of Object.entries(props)) {
      if (name === "children" || name === "ref") continue;
      if (typeof value === "function" && !name.startsWith("on")) {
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

// ── Layout primitives ────────────────────────────────────────────────

export const VStack = defineWidget((p) =>
  h(
    "div",
    {
      class: () => classNameFor(p, "pcui-vstack"),
      style: () => styleStr(p, `gap: ${p.gap ?? 0}px; padding: ${p.padding ?? 0}px`),
    },
    ...(p.children ?? []),
  ),
);

export const HStack = defineWidget((p) =>
  h(
    "div",
    {
      class: () => classNameFor(p, "pcui-hstack"),
      style: () => styleStr(p, `gap: ${p.gap ?? 0}px; padding: ${p.padding ?? 0}px`),
    },
    ...(p.children ?? []),
  ),
);

export const ZStack = defineWidget((p) =>
  h(
    "div",
    {
      class: () => classNameFor(p, "pcui-zstack"),
      style: () => styleStr(p),
    },
    ...(p.children ?? []),
  ),
);

export const Grid = defineWidget((p) =>
  h(
    "div",
    {
      class: () => classNameFor(p, "pcui-grid"),
      style: () =>
        styleStr(p, `grid-template-columns: repeat(${p.cols ?? 1}, 1fr); gap: ${p.gap ?? 0}px`),
    },
    ...(p.children ?? []),
  ),
);

export const Spacer = defineWidget((p) =>
  h("div", {
    class: () => classNameFor(p, "pcui-spacer"),
    style: () => styleStr(p),
  }),
);

export const Padding = defineWidget((p) => {
  const all = p.all ?? 0;
  const top = p.top ?? all;
  const right = p.right ?? all;
  const bottom = p.bottom ?? all;
  const left = p.left ?? all;
  return h(
    "div",
    {
      class: () => classNameFor(p, "pcui-padding"),
      style: () => styleStr(p, `padding: ${top}px ${right}px ${bottom}px ${left}px`),
    },
    ...(p.children ?? []),
  );
});

// ── Widgets ──────────────────────────────────────────────────────────

export const Label = defineWidget((p) =>
  h(
    "span",
    {
      class: () => classNameFor(p, "pcui-label"),
      style: () => styleStr(p),
    },
    p.text,
  ),
);

export const Button = defineWidget((p) =>
  h(
    "button",
    {
      class: () => classNameFor(p, "pcui-button"),
      style: () => styleStr(p),
      onclick: p.onClick,
    },
    p.label,
  ),
);

export const Canvas = defineWidget((p) =>
  h("canvas", {
    class: () => classNameFor(p, "pcui-canvas"),
    style: () => styleStr(p),
    width: p.width,
    height: p.height,
    ref: (el) => {
      // Reactive draw — re-runs whenever any signal `draw` reads changes.
      createEffect(() => {
        if (el && p.draw) p.draw(el.getContext("2d"));
      });
    },
  }),
);

// Webview — the universal "browser region" primitive (see plan).
//
// On the DOM backend, a Webview is a div; the mount callback receives
// the div and the app does whatever DOM it wants inside. On a future
// non-DOM backend (native / canvas with overlay / etc.) the same
// Webview allocates a real platform browser embed and still hands the
// mount callback a DOM element — the platform browser engine provides
// it inside the embed.
//
// Apps that need iframes, HTML rendering, MediaStream, or arbitrary
// browser features use Webview for that region. The rest of their UI
// stays in pc-ui widgets, portable across backends.
export const Webview = defineWidget((p) => {
  let cleanup;
  return h("div", {
    class: () => classNameFor(p, "pcui-webview"),
    style: () => styleStr(p),
    ref: (el) => {
      if (p.src) {
        const iframe = document.createElement("iframe");
        iframe.src = p.src;
        iframe.style.cssText = "width:100%;height:100%;border:0;";
        el.appendChild(iframe);
      } else if (p.html) {
        el.innerHTML = p.html;
      } else if (typeof p.mount === "function") {
        const result = p.mount(el);
        if (typeof result === "function") cleanup = result;
      }
      onCleanup(() => {
        if (cleanup) cleanup();
        while (el.firstChild) el.removeChild(el.firstChild);
      });
    },
  });
});

// ── Shell hook: useKeyHandler ────────────────────────────────────────
//
// `_activeWin` is set by defineApp's setup() while the component is
// executing; useKeyHandler reads it and registers the handler with
// cleanup tied to the Solid root.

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

// ── defineApp: pc shell integration ──────────────────────────────────
//
// Wraps mountWindow + the renderer's render. Apps export the result of
// defineApp as `{ create }`, matching pc's app contract.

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
          noMinimize: cfg.noMinimize,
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
        // dispose runs all onCleanup callbacks within Solid's tree
        // (keyboard handler, canvas effects, webview cleanup, …).
        if (dispose) dispose();
        dispose = null;
        win = null;
        container = null;
      }

      return { show, hide, isVisible, onQuit };
    },
  };
}
