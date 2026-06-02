import { createRenderer, ErrorBoundary } from "/vendor/solid/solid.mjs";
import { withActiveCss, activeCss, getActiveCss } from "./active-emotion.ts";
import { globalCss } from "./global-emotion.ts";
import { applyElementSpec } from "./primitives-impl.ts";
import type { ElementSpec } from "/js/lib/pc-ui/primitives.ts";
import type { StyleObject, StyleValue } from "/js/lib/pc-ui/types.ts";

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
    // Solid only calls replaceText on nodes it created via createTextNode.
    if (!(node instanceof Text)) return;
    node.data = t;
  },
  setProperty: (node: Node, name: string, value: unknown): void => {
    // Solid only calls setProperty on nodes it created via createElement.
    if (!(node instanceof Element)) return;
    if (name === "class") node.setAttribute("class", String(value));
    else if (name.startsWith("on") && typeof value === "function") {
      // value is Function; EventListener is the narrowest DOM event-handler type.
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

export const { effect, memo, createComponent, insert, spread, mergeProps } = r;

// Realize an inert widget spec (the plain DATA an app's primitives emit) into a
// host DOM node. This is the ONE place DOM is created. Primitives return specs,
// never nodes, so the app compartment can never reach the host realm through a
// returned node's `.ownerDocument` (Phase 0 spike gate C / the sandbox
// invariant). `style:{}` is resolved here, host-side, against the active
// window's emotion css.
function isElementSpec(v: unknown): v is ElementSpec {
  // Probe the _pcui discriminant via the narrowest structural type covering it.
  // oxlint-disable-next-line typescript/consistent-type-assertions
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
  // oxlint-disable-next-line typescript/consistent-type-assertions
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

// Resolve a StyleObject's reactive thunks to their snapshot values BEFORE
// handing the object to emotion. The type surface (types.ts StyleValue) advertises
// `() => value` thunks that "resolve at render time", but emotion's css(obj)
// only invokes a function interpolation when called with props (the `styled`
// path) — a bare css(obj) leaves `mergedProps` undefined, so the function case
// falls through and the property is SILENTLY DROPPED. We evaluate each thunk
// here, at the host-realm realize() seam (which is exactly "render time"), so a
// `() => "8px"` lands as "8px" rather than vanishing. Nested StyleObjects
// (`&:hover`, `@media …`) recurse. This is a render-time snapshot, not a live
// reactive binding — re-resolution happens on the next realize pass.
function resolveStyle(style: StyleObject): StyleObject {
  const out: StyleObject = {};
  for (const key in style) {
    let v: StyleValue = style[key];
    if (typeof v === "function") v = v();
    if (v !== null && typeof v === "object") out[key] = resolveStyle(v);
    else out[key] = v;
  }
  return out;
}

function classFor(spec: ElementSpec): string | undefined {
  const styleClass = spec.style ? activeCss(resolveStyle(spec.style)) : undefined;
  if (styleClass && spec.class) return `${styleClass} ${spec.class}`;
  return styleClass ?? spec.class;
}

function appendChildren(parent: Node, children: unknown): void {
  if (children == null || children === false) return;
  if (typeof children === "function") {
    // A FUNCTION child is a reactive binding (a `() => …` expression / signal
    // accessor / Solid For/Show output). Give it its own reactive slot: a marker
    // text node anchors the slot end (so insert manages only THIS child's nodes,
    // not the whole parent — markerless insert clobbers static siblings), and
    // insert defers the accessor into its own render-effect so the signals it
    // reads re-run only this binding.
    const marker = parent.appendChild(document.createTextNode(""));
    // Capture the active window css NOW (we're inside the synchronous render
    // scope). The insert effect re-runs LATER (on a signal change), outside that
    // scope — so re-establish the css before realize() resolves any style:{}, or
    // a reactive re-render of a STYLED spec throws "activeCss called outside a
    // window render scope". (A string/text child needs no css; the wrap is cheap
    // and correct for both.)
    const css = getActiveCss();
    // children is narrowed to function above; cast to the callable shape.
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const childFn = children as () => unknown;
    const accessor = css
      ? (): unknown => withActiveCss(css, () => toInsertable(childFn()))
      : (): unknown => toInsertable(childFn());
    insert(parent, accessor, marker);
    return;
  }
  if (Array.isArray(children)) {
    for (const c of children) appendChildren(parent, c);
    return;
  }
  parent.appendChild(realize(children));
}

// Map a reactive binding's CURRENT value to something Solid's `insert` can
// reconcile: specs → realized Nodes (recursively, incl. their own reactive
// children), arrays → mapped, nested accessors → resolved, primitives →
// passthrough (insert makes a text node). Runs inside insert's effect per change.
function toInsertable(v: unknown): unknown {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  if (typeof v === "function") return toInsertable((v as () => unknown)());
  if (Array.isArray(v)) return v.map(toInsertable);
  if (isElementSpec(v)) return realize(v);
  return v;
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
  // Spec §"Sandbox failure modes" row 3: the Solid root running an app's tree
  // has an error boundary at the top. Phase 1 ships reactivity (For/Show/
  // createSignal/createEffect), so a throw can happen long AFTER the first
  // synchronous pass — inside an app's createEffect, a For re-render on a signal
  // change, or a memo recompute. Wrapping the tree in Solid's ErrorBoundary
  // catches all of them: a caught throw renders the in-window BrokenAppFrame
  // (+ a Reload button) instead of escaping as an uncaught error that crashes
  // the shared host Solid instance / blanks the desktop. Other apps' windows
  // are unaffected (each app gets its own r.render root → its own boundary).
  //
  // The build of the app tree MUST run inside the boundary's catchError owner
  // so that the app's reactive computations (effects/For/memos) inherit the
  // boundary's error handler and route their later throws to it. ErrorBoundary
  // reads `props.children` *inside* its catchError scope (the vendored impl does
  // `catchError(() => props.children, setErrored)`), so we expose `children` as
  // a GETTER: reading it triggers realize(App()) under the catchError owner. A
  // plain pre-built value (or an eagerly-called thunk) would build the tree
  // OUTSIDE the boundary, leaving the app's effects unowned by it — and a
  // reactive throw would then escape uncaught (the exact failure-mode this
  // guards against; verified by errorboundary-e2e.mjs).
  //
  // Wrap the WHOLE r.render in the active-css scope too: Solid runs the render
  // thunk (which reads `children` → App() → realize) during render's
  // synchronous pass, so the css scope must still be active then. The getter
  // also re-wraps in withActiveCss so the Reload (reset) rebuild — which runs
  // later, outside this synchronous scope — still resolves style:{} against this
  // window's emotion instance.
  const buildTree = (): Node => {
    try {
      return realize(appRoot());
    } catch (err) {
      // Belt-and-suspenders: log the build-time throw at the source, then
      // re-throw so the boundary's signal flips (rendering BrokenAppFrame and
      // keeping `reset()` able to re-run App()). catchError catches both this
      // synchronous throw and later reactive ones.
      console.error("[pc-ui] app render failed (build-time)", err);
      throw err;
    }
  };
  // realize() builds the app's DOM eagerly (bypassing Solid's per-node
  // tracking), so when the boundary trips Solid disposes the reactive owner but
  // can't remove the already-inserted broken subtree. Track the realized app
  // root and remove it explicitly in the fallback, so the BrokenAppFrame
  // REPLACES the broken tree rather than rendering alongside it. The emotion
  // <style> child + the adopted base sheets are untouched (we remove only the
  // app-root node, not all shadow children).
  let appRootNode: Node | null = null;
  // ErrorBoundary's JSX.Element return (= ElementSpec, the inert spec type) is
  // structurally incompatible with the Renderer<Node> type parameter. At runtime
  // the renderer maps ElementSpec → Node via realize(); cast the tree-builder to
  // the NodeType-returning shape expected by r.render so TS accepts the call.
  // oxlint-disable typescript/consistent-type-assertions
  const treeBuilder = (): Node =>
    createComponent(ErrorBoundary, {
      // (err, reset) — `reset` re-reads `children` (re-runs App() + realize),
      // the Reload affordance the spec asks for.
      fallback: (err: unknown, reset: () => void) => {
        console.error("[pc-ui] app render failed (caught by ErrorBoundary)", err);
        if (appRootNode && appRootNode.parentNode) appRootNode.parentNode.removeChild(appRootNode);
        appRootNode = null;
        return brokenAppFrame(err, reset);
      },
      get children(): Node {
        const node = withActiveCss(css, buildTree);
        appRootNode = node;
        return node;
      },
    }) as Node;
  // oxlint-enable typescript/consistent-type-assertions
  // r.render is from the @ts-nocheck vendor bundle; TS infers its return as
  // undefined because the createRoot callback's let-disposer pattern is opaque
  // to control-flow analysis. At runtime createRoot calls the callback
  // synchronously, so disposer is always set. The ?? fallback makes the type
  // () => void without a cast; the no-op branch is dead code at runtime.
  const dispose = withActiveCss(css, () => r.render(treeBuilder, shadowRoot) ?? (() => {}));
  return dispose;
}

// Mount an inert spec into a BODY-MOUNTED floating layer — the shared seam for
// popovers / menus / context menus / modal dialogs that float ABOVE app windows
// (not inline in the app's shadow root). The content is realized under the
// GLOBAL emotion css (globalCss → document.head), because outside the shadow the
// window's shadow-scoped emotion <style> wouldn't reach it; theme tokens still
// inherit from :root. Returns:
//   el         — the outer position:fixed wrapper (use for left/top placement +
//                getBoundingClientRect + event listeners + querySelector)
//   contentEl  — the first realized child inside the wrapper (use for data-state
//                / data-* / aria-* attribute mutations — the emotion CSS selectors
//                `&[data-state="open"]` live on the styled child, not the wrapper)
//   dispose()  — removes the layer
// Host-realm; the layer is fixed-positioned above windows.
export function mountInBody(spec: unknown): { el: HTMLElement; contentEl: HTMLElement; dispose: () => void } {
  const layer = document.createElement("div");
  layer.dataset.pcuiFloat = "";
  // Float above app windows but below the taskbar — matches v1's --z-modal (800)
  // band: menus/dialogs sit above always-on-top windows (700) and below the bar
  // (--z-taskbar 1000). The taskbar must occlude the Start-menu in-flight slide,
  // not be covered by it (v1 cb-start-menu.css: z-index:var(--z-modal)).
  layer.style.cssText = "position:fixed;left:0;top:0;z-index:calc(var(--z-modal) + 1);";
  let node: Node | null = null;
  // realize()'s classFor calls activeCss(); a floater has no per-window scope, so
  // its style:{} resolves against the global (head) emotion instance instead.
  withActiveCss(globalCss, () => {
    node = realize(spec);
  });
  if (node) layer.appendChild(node);
  document.body.appendChild(layer);
  // contentEl: the realized styled child. Emotion &[data-state] selectors live on
  // this element; data-state must be set here, not on the wrapper.
  const contentEl = (layer.firstElementChild instanceof HTMLElement ? layer.firstElementChild : layer);
  return {
    el: layer,
    contentEl,
    dispose: () => {
      if (layer.parentNode) layer.parentNode.removeChild(layer);
    },
  };
}

// In-window error placeholder (spec §"Sandbox failure modes" row 3). Renders the
// caught error + a Reload button that re-runs the app's App() via the
// ErrorBoundary `reset` callback. Built with raw DOM (host-realm) so it can't
// itself re-enter the app's failing tree.
function brokenAppFrame(err: unknown, reload?: () => void): Node {
  const el = document.createElement("div");
  el.setAttribute("role", "alert");
  el.style.cssText =
    "padding:12px;font:13px/1.45 ui-monospace,monospace;color:rgb(var(--c-fg) / 0.92);" +
    "white-space:pre-wrap;display:flex;flex-direction:column;gap:10px;align-items:flex-start;";
  const msg = document.createElement("div");
  msg.textContent = "⚠ Something went wrong\n\n" + (err instanceof Error ? err.message : String(err));
  el.appendChild(msg);
  if (reload) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "Reload";
    btn.style.cursor = "var(--cursor-pointer)";
    btn.addEventListener("click", () => reload());
    el.appendChild(btn);
  }
  return el;
}
