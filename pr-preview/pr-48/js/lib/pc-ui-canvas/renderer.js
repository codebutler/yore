// Solid universal renderer for the canvas backend + the bound h()
// hyperscript.
//
// The ~10 callbacks below define how Solid's primitive operations
// (createElement, setProperty, insertNode, ...) map to our canvas-
// node shape: { type, props, children, _parent, yoga, x, y, w, h }.
// paint.js + layout.js + hit-test.js consume those nodes.
//
// `type` is the universal primitive kind — "box" | "text" | "image"
// (canvas-backend doesn't have its own widgets; everything is one of
// these three). Apps and widgets never see this object shape; they
// call h("box" / "text" / "image", props, ...children) and Solid
// tracks reactivity + reconciliation through createElement /
// setProp / insert.

import { createRenderer } from "solid-js";
import { makeHyperscript } from "../pc-ui/h.js";
import {
  createYogaNode,
  applyYogaProp,
  attachYogaChild,
  detachYogaChild,
  freeYogaTree,
  inferGridRows,
} from "./yoga-bind.js";
import { schedulePaint, setPaintCallback } from "./scheduler.js";

export { schedulePaint, setPaintCallback };

const renderer = createRenderer({
  createElement(kind) {
    return /** @type {any} */ ({
      type: kind,
      props: {},
      children: [],
      _parent: null,
      yoga: createYogaNode(kind),
      x: 0,
      y: 0,
      w: 0,
      h: 0,
    });
  },
  createTextNode(value) {
    // A bare string child of an h("box", ...) call lands here. We
    // wrap as a "text" primitive so paint.js's content-dispatch
    // picks it up — there's no separate canvas-side text-node kind.
    return /** @type {any} */ ({
      type: "text",
      props: { text: String(value ?? "") },
      children: [],
      _parent: null,
      yoga: createYogaNode("text"),
      x: 0,
      y: 0,
      w: 0,
      h: 0,
    });
  },
  replaceText(textNode, value) {
    textNode.props.text = String(value ?? "");
    applyYogaProp(textNode, "text", textNode.props.text);
    schedulePaint();
  },
  setProperty(node, name, value) {
    // Universal primitives use `src` (Image) and `text` (Text) prop
    // names. paint.js reads node.props.icon / node.props.text; route
    // through here so the renderer-side names match.
    if (name === "src") {
      node.props.icon = value;
      applyYogaProp(node, "icon", value);
    } else if (name === "text") {
      node.props.text = value;
      applyYogaProp(node, "text", value);
    } else if (name === "style" && value && typeof value === "object") {
      // The DOM backend's writeStyleProp pulls non-CSS hints
      // (onClick, state) out of the style object so the same widget
      // recipe ({...recipe, onClick}) works on both backends. Mirror
      // that here so canvas hit-test (which reads node.props.onClick)
      // and the state-branch resolver (which reads node.props.active)
      // see the same shape regardless of where the prop was set.
      if ("onClick" in value) node.props.onClick = value.onClick;
      if ("active" in value) node.props.active = value.active;
      node.props.style = value;
      applyYogaProp(node, "style", value);
    } else {
      node.props[name] = value;
      applyYogaProp(node, name, value);
    }
    schedulePaint();
  },
  insertNode(parent, node, anchor) {
    node._parent = parent;
    const idx = anchor ? parent.children.indexOf(anchor) : parent.children.length;
    parent.children.splice(idx, 0, node);
    attachYogaChild(parent, node, idx);
    inferGridRows(parent);
    schedulePaint();
  },
  isTextNode(node) {
    return node.type === "text";
  },
  removeNode(parent, node) {
    const idx = parent.children.indexOf(node);
    if (idx >= 0) parent.children.splice(idx, 1);
    detachYogaChild(parent, node);
    freeYogaTree(node);
    node._parent = null;
    inferGridRows(parent);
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
export const h = makeHyperscript({ createElement, setProp, insert, effect });
