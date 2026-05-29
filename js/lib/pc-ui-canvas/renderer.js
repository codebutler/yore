// Canvas backend renderer. Instead of touching the DOM, the universal
// Solid renderer builds a tree of plain-object nodes:
//
//   { type, props, children, _parent, x, y, w, h }
//
// The type is the semantic widget tag we choose (vstack, button, …);
// layout.js + paint.js consume the tree. Every reactive update
// (setProperty, replaceText, insertNode, removeNode) schedules a single
// rAF repaint via the schedulePaint helper.

import { createRenderer } from "../../../vendor/solid/solid.mjs";

let pendingPaint = false;
let paintCallback = /** @type {(() => void)|null} */ (null);

export function setPaintCallback(cb) {
  paintCallback = cb;
}

export function schedulePaint() {
  if (pendingPaint || !paintCallback) return;
  pendingPaint = true;
  requestAnimationFrame(() => {
    pendingPaint = false;
    if (paintCallback) paintCallback();
  });
}

const renderer = createRenderer({
  createElement(tag) {
    return /** @type {any} */ ({ type: tag, props: {}, children: [], _parent: null });
  },
  createTextNode(value) {
    return /** @type {any} */ ({
      type: "#text",
      props: { text: String(value ?? "") },
      children: [],
      _parent: null,
    });
  },
  replaceText(textNode, value) {
    textNode.props.text = String(value ?? "");
    schedulePaint();
  },
  setProperty(node, name, value) {
    node.props[name] = value;
    schedulePaint();
  },
  insertNode(parent, node, anchor) {
    node._parent = parent;
    if (anchor) {
      const idx = parent.children.indexOf(anchor);
      parent.children.splice(idx, 0, node);
    } else {
      parent.children.push(node);
    }
    schedulePaint();
  },
  isTextNode(node) {
    return node.type === "#text";
  },
  removeNode(parent, node) {
    const idx = parent.children.indexOf(node);
    if (idx >= 0) parent.children.splice(idx, 1);
    node._parent = null;
    schedulePaint();
  },
  getParentNode(node) {
    return node._parent;
  },
  getFirstChild(node) {
    return node.children[0] || null;
  },
  getNextSibling(node) {
    if (!node._parent) return null;
    const idx = node._parent.children.indexOf(node);
    return node._parent.children[idx + 1] || null;
  },
});

export const { render, effect, insert, setProp, createElement } = renderer;

// h(tag, props, ...children) — same hyperscript shape as pc-ui-dom.
// Function-valued non-event props become reactive via effect; children
// pass through insert (handles thunks, arrays, primitives, nulls).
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
