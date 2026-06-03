import { createRenderer } from "solid";

// The single Solid universal renderer instance, wired to real DOM node ops.
// Extracted from renderer.ts so the host-realm primitive impl can reach the
// reactive `effect` (Solid's createRenderEffect) for the reactive Canvas draw
// WITHOUT importing renderer.ts (which imports primitives-impl.ts — a cycle).
// App compartments never import this; reactivity is created in the host's single
// Solid instance. The renderer is "universal" so a canvas backend can swap node
// ops later without touching widget code.
//
// `createRenderer` comes from the `// @ts-nocheck` vendor bundle (typed any), so
// the option callbacks carry explicit param types here under strict TS.
const r = createRenderer({
  createElement: (tag: string): Node => document.createElement(tag),
  createTextNode: (t: string): Node => document.createTextNode(t),
  replaceText: (node: Node, t: string): void => {
    // Solid only calls replaceText on nodes it created via createTextNode.
    if (!(node instanceof Text)) return;
    node.data = t;
  },
  setProperty: (node: Node, name: string, value: unknown): void => {
    // Solid only calls setProperty on nodes it created via createElement.
    if (!(node instanceof Element)) return;
    if (name === "class") node.setAttribute("class", String(value));
    else if (name.startsWith("on") && typeof value === "function") {
      // value is a function (guarded above); EventListener is the narrowest DOM type.
      // oxlint-disable-next-line typescript/consistent-type-assertions
      node.addEventListener(name.slice(2).toLowerCase(), value as EventListener);
    } else if (value == null) node.removeAttribute(name);
    else node.setAttribute(name, String(value));
  },
  insertNode: (parent: Node, node: Node, anchor?: Node): void => {
    parent.insertBefore(node, anchor ?? null);
  },
  removeNode: (parent: Node, node: Node): void => {
    parent.removeChild(node);
  },
  isTextNode: (node: Node): boolean => node.nodeType === 3,
  getParentNode: (node: Node): Node | undefined => node.parentNode ?? undefined,
  getFirstChild: (node: Node): Node | undefined => node.firstChild ?? undefined,
  getNextSibling: (node: Node): Node | undefined => node.nextSibling ?? undefined,
});

/** The renderer's reactive/DOM ops. `effect` is Solid's createRenderEffect. */
export const { effect, memo, createComponent, insert, spread, mergeProps, render } = r;
