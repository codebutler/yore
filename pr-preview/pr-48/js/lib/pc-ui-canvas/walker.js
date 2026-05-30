// Primitive-tree walker for the canvas backend. Consumes the
// {kind:"box"|"text"|"image", style, children|value|src} trees that
// the universal widgets in js/lib/pc-ui/ produce, and builds the
// {type, props, children, _parent, yoga} nodes that layout.js +
// paint.js + hit-test.js operate on.
//
// Reactivity: any prop whose value is a FUNCTION becomes a tracked
// Solid effect — read inside the effect, write to the canvas node,
// schedule a repaint. Static props are written once. Children that
// are functions returning an array re-reconcile on change.
//
// No Solid createRenderer (no per-node setProperty dispatch), no
// hyperscript. The walker is a single pass over the primitive tree
// at mount; subsequent updates are scoped to the reactive
// bindings the walker installed.

import { createRoot, createEffect } from "solid-js";
import {
  createYogaNode,
  applyYogaProp,
  attachYogaChild,
  detachYogaChild,
  freeYogaTree,
  inferGridRows,
} from "./yoga-bind.js";
import { schedulePaint } from "./scheduler.js";

// Build the canvas-node for a primitive. Returns the node; caller
// attaches it to the parent. `parent` is the canvas-node it's nested
// under (used so child detach can find its slot).
function build(prim) {
  const node = {
    type: prim.kind, // "box" | "text" | "image"
    props: {},
    children: [],
    _parent: null,
    yoga: createYogaNode(prim.kind),
    x: 0,
    y: 0,
    w: 0,
    h: 0,
  };

  applyProp(node, "style", prim.style);

  if (prim.kind === "text") {
    applyProp(node, "text", prim.value);
  } else if (prim.kind === "image") {
    applyProp(node, "imageSrc", prim.src);
  } else if (prim.kind === "box") {
    attachChildren(node, prim.children);
  }
  return node;
}

// Set a single prop on a canvas node. If the value is a function and
// the prop name doesn't start with "on" (events), treat it as a
// reactive getter and install an effect.
function applyProp(node, name, value) {
  if (typeof value === "function" && !name.startsWith("on")) {
    createEffect(() => {
      const v = value();
      writeProp(node, name, v);
      schedulePaint();
    });
  } else {
    writeProp(node, name, value);
  }
}

function writeProp(node, name, value) {
  // Map widget-level prop names to the shape paint+layout expect.
  if (name === "style") {
    node.props.style = value;
    applyYogaProp(node, "style", value);
    return;
  }
  if (name === "text") {
    node.props.text = value;
    applyYogaProp(node, "text", value);
    return;
  }
  if (name === "imageSrc") {
    // paint.js's paintIconContent reads node.props.icon. Until the
    // paint dispatch is renamed to paintImageContent, route image src
    // through that same prop — the loader accepts any URL.
    node.props.icon = value;
    applyYogaProp(node, "icon", value);
    return;
  }
  // onClick et al. — straight pass-through to props, consumed by
  // canvas-side click handlers in defineApp via hit-test.
  node.props[name] = value;
}

// Attach a primitive's children list to a canvas node. A child may be:
//   * a primitive object (static node)
//   * a function returning a primitive or an array of primitives
//     (reactive children — re-resolved on signal change)
function attachChildren(parent, children) {
  for (let i = 0; i < children.length; i++) {
    const c = children[i];
    if (typeof c === "function") {
      installReactiveChildren(parent, c, i);
    } else {
      const childNode = build(c);
      addChild(parent, childNode);
    }
  }
  inferGridRows(parent);
}

// Reactive child slot. `getter` returns the current child(ren) for
// this slot; on each signal change we destroy the previous nodes
// in the slot and rebuild fresh. Naive — fine for the small,
// signal-driven re-renders in pc-ui apps; can grow into a keyed
// diff later if perf demands.
function installReactiveChildren(parent, getter, slotIdx) {
  let prevNodes = [];
  createEffect(() => {
    const result = getter();
    // Detach old.
    for (const n of prevNodes) removeChild(parent, n);
    prevNodes = [];
    // Attach new.
    const list = Array.isArray(result) ? result : result ? [result] : [];
    for (const prim of list) {
      if (prim == null || prim === false) continue;
      const childNode = build(prim);
      addChild(parent, childNode);
      prevNodes.push(childNode);
    }
    inferGridRows(parent);
    schedulePaint();
  });
  void slotIdx; // slot positioning could be honored if we ever
  // interleave reactive + static children in a single Box. Today
  // every reactive-children Box passes a single function child, so
  // slot index doesn't matter — appends are fine.
}

function addChild(parent, child) {
  child._parent = parent;
  parent.children.push(child);
  attachYogaChild(parent, child, parent.children.length - 1);
}

function removeChild(parent, child) {
  const idx = parent.children.indexOf(child);
  if (idx >= 0) parent.children.splice(idx, 1);
  detachYogaChild(parent, child);
  freeYogaTree(child);
  child._parent = null;
}

// Render a widget function into a root node. Returns a dispose
// function that tears down all reactive bindings + frees yoga.
export function render(componentFn, rootNode) {
  let dispose = () => {};
  createRoot((d) => {
    dispose = d;
    const tree = componentFn();
    const node = build(tree);
    addChild(rootNode, node);
    schedulePaint();
  });
  return () => {
    dispose();
    // Detach + free everything under root.
    while (rootNode.children.length > 0) {
      removeChild(rootNode, rootNode.children[0]);
    }
  };
}
