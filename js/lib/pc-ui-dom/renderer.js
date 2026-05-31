// Solid universal renderer for the DOM backend + the bound h()
// hyperscript.
//
// kind → element: box → <div>, text → <span>, image → <span> (mask-
// image trick for tint-able icons / pixel art), canvas → <canvas>.
// Style objects go through the per-window emotion css() instance for
// class-name generation; a few CSS hints (gridColumn / gridRow /
// onClick / state) get pulled off the style and applied via inline
// style / addEventListener / class flag.

import { createRenderer, createEffect } from "solid-js";
import { makeHyperscript } from "../pc-ui/h.js";
import { activeCss } from "./active-emotion.js";
import { tracksToCss, placementToCss, normalizeGap } from "../pc-ui-recipes/grid.js";

// Universal primitive kinds → native HTML host. The widget layer
// never names HTML tags directly; it calls h("checkbox", ...) and
// this table translates. A canvas-style backend would have a
// completely different mapping (its own paint per kind) without any
// widget needing to change.
const KIND_TO_TAG = {
  // Containers + content leaves.
  box: "div",
  text: "span",
  image: "span",
  // Escape hatch — apps that need raw 2D context drawing.
  canvas: "canvas",
  // Form kinds. The renderer also stamps the right `type` attribute
  // on the <input> ones in createElement below.
  "text-field": "input",
  "text-area": "textarea",
  checkbox: "input",
  radio: "input",
  slider: "input",
  select: "select",
  option: "option",
  // Media — escape-hatch host elements for getUserMedia / MediaSource /
  // <audio>/<video> file playback. DOM-only; a future canvas backend
  // would need its own per-app primitives.
  video: "video",
  audio: "audio",
};

// `type` attribute to stamp on the underlying <input> for each form
// kind whose HTML tag is "input". (The browser cares about the type
// at creation time for some IDL props.)
const INPUT_TYPE = {
  "text-field": "text",
  checkbox: "checkbox",
  radio: "radio",
  slider: "range",
};

// IDL props that don't reflect cleanly through setAttribute — checked,
// value, selected need direct property assignment so the live state
// matches what the user sees.
const IDL_PROPS = new Set(["checked", "value", "selected", "disabled", "name", "type"]);

const renderer = createRenderer({
  createElement(kind) {
    // Universal primitives go through KIND_TO_TAG (box → div, text →
    // span, image → span, text-field → input, …). Anything not in the
    // table is passed through verbatim to document.createElement —
    // that covers custom elements with dashes (cb-tree, cb-statusbar, …)
    // AND raw HTML names like `button`, `ul`, `li`, `a`, `pre`, `iframe`,
    // `aside` that apps reach for when the pc-ui widget set doesn't
    // cover the case. Typos produce an HTMLUnknownElement (visible
    // misbehavior), which is preferable to the prior silent-div
    // fallback that hid bugs like `h("button")` → `<div>`.
    const tag = KIND_TO_TAG[kind] || kind;
    const el = document.createElement(tag);
    el.dataset.pcui = kind;
    // Pre-stamp the input-type for form kinds backed by <input>; this
    // doesn't change after createElement (kind is fixed at construction)
    // so it can land before any props.
    if (INPUT_TYPE[kind] && tag === "input") el.type = INPUT_TYPE[kind];
    return el;
  },
  createTextNode(value) {
    return /** @type {any} */ (document.createTextNode(String(value ?? "")));
  },
  replaceText(textNode, value) {
    /** @type {any} */ (textNode).data = String(value ?? "");
  },
  setProperty(node, name, value) {
    if (name === "style") return writeStyleProp(node, value);
    if (name === "text") return writeTextProp(node, value);
    if (name === "src") return writeImageSrc(node, value);
    if (name === "draw") return writeCanvasDraw(node, value);
    if (name === "width" || name === "height") {
      if (value != null) /** @type {any} */ (node)[name] = value;
      return;
    }
    if (name === "class" || name === "className") {
      if (value == null) node.removeAttribute("class");
      else node.setAttribute("class", String(value));
      return;
    }
    if (name.startsWith("on") && typeof value === "function") {
      /** @type {any} */ (node)[name.toLowerCase()] = value;
      return;
    }
    // Form-element IDL props need direct assignment so the live state
    // matches user-visible state (input.checked, input.value, etc.).
    // Custom elements (cb-select, cb-tree, …) are the opposite — they
    // observe attributes via attributeChangedCallback / getAttribute,
    // not raw IDL property writes, so for those we go through
    // setAttribute. `tagName.includes("-")` is the standard custom-
    // element discriminator.
    if (IDL_PROPS.has(name)) {
      const tag = /** @type {any} */ (node).tagName;
      if (tag && typeof tag === "string" && tag.includes("-")) {
        if (value == null || value === false) node.removeAttribute(name);
        else if (value === true) node.setAttribute(name, "");
        else node.setAttribute(name, String(value));
      } else if (value == null) {
        // `name=undefined` for a Checkbox with no `name` prop used to
        // stringify to the literal "undefined" on input.name. Removing
        // the attribute matches what `<input>` does when name is unset.
        node.removeAttribute(name);
        try {
          /** @type {any} */ (node)[name] = "";
        } catch {}
      } else {
        /** @type {any} */ (node)[name] = value;
      }
      return;
    }
    if (value == null) node.removeAttribute(name);
    else if (value === true || value === false) {
      if (value) node.setAttribute(name, "");
      else node.removeAttribute(name);
    } else node.setAttribute(name, String(value));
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

export const { render, effect, insert, setProp, createElement } = renderer;
export const h = makeHyperscript({ createElement, setProp, insert, effect });

// ── per-prop writers ─────────────────────────────────────────────────

// One-time deprecation warning per call-site for `style: { className }` /
// `style: { class }`. Phase 0 — Phase 5 will remove the props entirely
// and apps must use `style: {}` exclusively. We dedupe on the stringified
// className value because that's the cheapest stable per-call-site key
// available at runtime (the renderer doesn't see file/line info).
const _classNameDeprecationSeen = /** @type {Set<string>} */ (new Set());
function warnClassNameDeprecated(value) {
  const key = String(value);
  if (_classNameDeprecationSeen.has(key)) return;
  _classNameDeprecationSeen.add(key);
  console.warn(
    "[pc-ui] className/class is deprecated; use style: {} for inline styles. " +
      "See <repo>/js/lib/pc-ui/STYLE-CONVENTIONS.md " +
      `(seen on: ${JSON.stringify(key)})`,
  );
}

function writeStyleProp(el, style) {
  if (!style) {
    el.className = "";
    el.removeAttribute("style");
    return;
  }
  const {
    onClick,
    state,
    gridColumn,
    gridRow,
    className,
    class: classAlias,
    gridTemplateColumns,
    gridTemplateRows,
    gap,
    ...rest
  } = style;

  if (onClick != null) {
    if (el._pcuiClick) el.removeEventListener("click", el._pcuiClick);
    el.addEventListener("click", onClick);
    el._pcuiClick = onClick;
  }

  // Stringify grid helper shapes (track arrays, numeric col counts,
  // {x,y} gaps) — emotion css() needs CSS strings.
  if (gridTemplateColumns != null) rest.gridTemplateColumns = tracksToCss(gridTemplateColumns);
  if (gridTemplateRows != null) rest.gridTemplateRows = tracksToCss(gridTemplateRows);
  if (gap != null) {
    const g = normalizeGap(gap);
    if (g) rest.gap = `${g.row}px ${g.column}px`;
  }

  // className / class inside style — DEPRECATED. We still apply it so
  // nothing breaks during the multi-phase refactor, but warn once per
  // value so app authors see the trail and can convert. Phase 5 will
  // delete these branches and apps will go through `style: {}` only.
  // The `class` alias is treated the same way for symmetry — the two
  // names appear in app code interchangeably.
  if (className != null) warnClassNameDeprecated(className);
  if (classAlias != null) warnClassNameDeprecated(classAlias);

  // Capture the per-window emotion css() at first style-write (when
  // activeCss.current is live — set by defineApp/text/filer/etc.
  // around the synchronous Solid render call). Later effect-driven
  // re-runs for reactive style props happen OUTSIDE that scope and
  // would otherwise see activeCss.current === null, silently dropping
  // the emotion class. Stashing on the element keeps the right
  // instance per-window without leaking across apps.
  if (!el._pcuiCss && activeCss.current) el._pcuiCss = activeCss.current;
  const css = el._pcuiCss || activeCss.current;
  const cls = [];
  if (css) cls.push(css(rest));
  if (state === "active") cls.push("is-active");
  if (className) cls.push(className);
  if (classAlias) cls.push(classAlias);
  el.className = cls.join(" ");

  if (gridColumn != null) el.style.gridColumn = placementToCss(gridColumn) || "";
  else el.style.removeProperty("grid-column");
  if (gridRow != null) el.style.gridRow = placementToCss(gridRow) || "";
  else el.style.removeProperty("grid-row");
}

function writeTextProp(el, value) {
  el.textContent = String(value ?? "");
}

function writeImageSrc(el, src) {
  if (!src) {
    el.style.maskImage = "";
    el.style.webkitMaskImage = "";
    el.style.backgroundColor = "";
    return;
  }
  el.style.maskImage = `url(${src})`;
  el.style.webkitMaskImage = `url(${src})`;
  el.style.backgroundColor = "currentColor";
  el.style.display = "inline-block";
  el.style.maskSize = "contain";
  el.style.webkitMaskSize = "contain";
  el.style.maskRepeat = "no-repeat";
  el.style.webkitMaskRepeat = "no-repeat";
}

// Reactive 2D-context draw callback. h() excludes "draw" from its
// function-returning-value effect wrap (the draw fn needs a context,
// not its own return value), so this is called once with the original
// callback. We install a createEffect that runs draw(ctx) — any
// signal read INSIDE draw retriggers via Solid's tracking.
function writeCanvasDraw(el, draw) {
  if (typeof draw !== "function") return;
  createEffect(() => draw(el.getContext("2d")));
}
