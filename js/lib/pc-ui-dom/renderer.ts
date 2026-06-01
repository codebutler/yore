import { createRenderer } from "/vendor/solid/solid.mjs";
import { withActiveCss, activeCss } from "./active-emotion.ts";
import { applyElementSpec } from "./primitives-impl.ts";
import type { ElementSpec } from "/js/lib/pc-ui/primitives.ts";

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

// Realize an inert widget spec (the plain DATA an app's primitives emit) into a
// host DOM node. This is the ONE place DOM is created. Primitives return specs,
// never nodes, so the app compartment can never reach the host realm through a
// returned node's `.ownerDocument` (Phase 0 spike gate C / the sandbox
// invariant). `style:{}` is resolved here, host-side, against the active
// window's emotion css.
function isElementSpec(v: unknown): v is ElementSpec {
  return typeof v === "object" && v !== null && (v as { _pcui?: string })._pcui === "el";
}

// App() returns arbitrary data across the SES membrane, so realize must treat
// every spec's `tag` as untrusted: a forged spec must not be able to create a
// script / navigation / unsandboxed-external-load element (Phase 1 code-review
// CRITICAL #3). Denied tags render as an inert <div>. Custom elements (cb-*)
// and ordinary content/form tags pass through.
const DENIED_TAGS = new Set([
  "script", "iframe", "object", "embed", "link", "style", "meta", "base",
  "frame", "frameset", "form", "input[type=image]",
]);

export function realize(spec: unknown): Node {
  // Solid's automatic JSX runtime wraps a component's `children` in a lazy
  // getter function (for reactivity). Resolve it the way Solid's own `insert`
  // does — call it and realize the result — rather than stringifying it.
  if (typeof spec === "function") return realize((spec as () => unknown)());
  if (isElementSpec(spec)) {
    let tag = String(spec.tag);
    if (DENIED_TAGS.has(tag.toLowerCase())) {
      console.warn(`[pc-ui] refusing to realize <${tag}> — rendered inert <div>`);
      tag = "div";
    }
    const el = document.createElement(tag);
    const cls = classFor(spec);
    if (cls) el.setAttribute("class", cls);
    // The host-realm primitive impl applies native attrs, wires projected
    // events (sanitized — no DOM `target` leaks), builds NativeSelect options,
    // runs Canvas draw / FileInput wiring, and hands out the BoxController.
    applyElementSpec(el, spec);
    appendChildren(el, spec.children);
    return el;
  }
  // Any non-spec leaf (string / number / etc.) becomes a text node; arrays are
  // flattened by appendChildren before reaching here.
  return document.createTextNode(spec == null ? "" : String(spec));
}

function classFor(spec: ElementSpec): string | undefined {
  const styleClass = spec.style ? activeCss(spec.style) : undefined;
  if (styleClass && spec.class) return `${styleClass} ${spec.class}`;
  return styleClass ?? spec.class;
}

function appendChildren(parent: Node, children: unknown): void {
  if (children == null || children === false) return;
  if (typeof children === "function") {
    appendChildren(parent, (children as () => unknown)());
    return;
  }
  if (Array.isArray(children)) {
    for (const c of children) appendChildren(parent, c);
    return;
  }
  parent.appendChild(realize(children));
}

// Mount an app's widget tree into a shadow root with its emotion scope.
// `appRoot` is the app's `App` (or a thunk calling it): it runs in the app
// compartment and returns an INERT spec; `realize` (host-realm) turns that spec
// into DOM. withActiveCss installs the window's css() so the realize pass
// resolves each spec's style:{} against this window's emotion instance.
export function mountWidget(
  appRoot: () => unknown,
  shadowRoot: ShadowRoot,
  css: (s: object) => string,
): () => void {
  // Wrap the WHOLE r.render in the active-css scope: Solid runs the inner thunk
  // (which calls App() then realize()) during render's synchronous pass, so the
  // scope must still be active then. Scoping only around appRoot() would exit
  // before realize runs.
  const dispose: unknown = withActiveCss(css, () =>
    r.render(() => {
      // A throw while building the tree (App() or realize) must not escape the
      // app's root and crash boot — render an in-window placeholder instead
      // (spec §"Sandbox failure modes" row 3). This Phase-0 stub stands in for
      // the real BrokenAppFrame widget + a proper Solid ErrorBoundary, which
      // arrive with the reactive widget catalog in Phase 1.
      try {
        return realize(appRoot());
      } catch (err) {
        console.error("[pc-ui] app render failed", err);
        return brokenAppFrame(err);
      }
    }, shadowRoot as unknown as HTMLElement),
  );
  return dispose as () => void;
}

function brokenAppFrame(err: unknown): Node {
  const el = document.createElement("div");
  el.setAttribute("role", "alert");
  el.style.cssText = "padding:12px;font:13px/1.45 ui-monospace,monospace;color:#a33;white-space:pre-wrap;";
  const msg = String((err as { message?: string })?.message ?? err);
  el.textContent = "⚠ Something went wrong\n\n" + msg;
  return el;
}
