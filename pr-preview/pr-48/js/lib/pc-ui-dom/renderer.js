// Solid universal renderer + the `h()` hyperscript bound to it. The
// renderer is the ONLY place that touches the DOM API directly; widget
// impls call `h()` and let solid-js/universal handle reactivity,
// children insertion, and prop diffing. Swap the ~12 callbacks below to
// target a non-DOM backend without touching the widget impls.

import { createRenderer } from "../../../vendor/solid/solid.mjs";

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

export const { render, effect, insert, setProp, createElement } = renderer;

// h(tag, props, ...children) — tiny hyperscript. Function-valued
// non-event props become reactive (wrapped in `effect`); children pass
// through `insert`, which handles thunks, arrays, primitives, nulls.
export function h(tag, props, ...children) {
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
