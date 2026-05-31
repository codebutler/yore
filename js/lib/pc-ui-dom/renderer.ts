import { createRenderer } from "/vendor/solid/solid.mjs";
import { withActiveCss } from "./active-emotion.ts";

// Solid universal renderer wired to real DOM node ops. Host-realm code: the
// app compartment never imports this — it builds its widget tree by calling
// the host-instantiated pc-ui primitives (which run here, host-side), so all
// reactivity is created in the host's single Solid instance (Phase 0 spike
// gate B). The renderer is "universal" so a canvas backend can swap node ops
// later without touching widget code.
//
// `createRenderer` comes from the `// @ts-nocheck` vendor bundle (typed any),
// so the option callbacks carry explicit param types here under strict TS.
const r = createRenderer({
  createElement: (tag: string): Node => document.createElement(tag),
  createTextNode: (t: string): Node => document.createTextNode(t),
  replaceText: (node: Node, t: string): void => {
    (node as Text).data = t;
  },
  setProperty: (node: Node, name: string, value: unknown): void => {
    const el = node as Element;
    if (name === "class") el.setAttribute("class", value as string);
    else if (name.startsWith("on") && typeof value === "function") {
      el.addEventListener(name.slice(2).toLowerCase(), value as EventListener);
    } else if (value == null) el.removeAttribute(name);
    else el.setAttribute(name, String(value));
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

export const { effect, memo, createComponent, insert, spread, mergeProps } = r;

// Build a host DOM element with an optional class and reactively-inserted
// children. Primitives call this so they never touch `document` directly
// (the renderer owns the one DOM seam). `children` may be a value, a thunk,
// or a nested element — `insert` handles each reactively.
export function createEl(tag: string, className: string | undefined, children: unknown): Node {
  const el = document.createElement(tag);
  if (className) el.setAttribute("class", className);
  if (children != null) insert(el, () => children);
  return el;
}

// Mount an app's widget tree into a shadow root with its emotion scope.
// `tree` is the (already jsx-built) root node thunk; withActiveCss installs
// the window's css() so primitives' style:{} resolve against this window.
export function mountWidget(
  tree: () => Node,
  shadowRoot: ShadowRoot,
  css: (s: object) => string,
): () => void {
  // Wrap the WHOLE r.render in the active-css scope: Solid resolves component
  // bodies (where primitives call activeCss) during render's synchronous pass,
  // which is after the inner tree() thunk returns its createComponent wrapper.
  // Scoping only the thunk would exit before those bodies execute.
  const dispose: unknown = withActiveCss(css, () =>
    r.render(tree, shadowRoot as unknown as HTMLElement),
  );
  return dispose as () => void;
}
