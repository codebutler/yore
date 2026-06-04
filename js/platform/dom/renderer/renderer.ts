import { ErrorBoundary, createRoot } from "solid";
import { globalCss } from "./global-emotion.ts";
import { applyElementSpec } from "./primitives-impl.ts";
import { effect, memo, createComponent, insert, spread, mergeProps, render } from "./renderer-instance.ts";
import type { ElementSpec } from "/js/ui/primitives.ts";
import type { StyleObject, StyleValue } from "/js/ui/types.ts";
import type { CssScope } from "/js/platform/contract/renderer.ts";

// Host-realm rendering. The single Solid universal renderer lives in
// renderer-instance.ts (so primitives-impl.ts can reach `effect` without a
// cycle); this module owns realize() / mountWidget() / mountInBody(). The app
// compartment never imports either — it builds its widget tree by calling the
// host-instantiated pc-ui primitives (which run here, host-side), so all
// reactivity is created in the host's single Solid instance.
export { effect, memo, createComponent, insert, spread, mergeProps };

// Realize an inert widget spec (the plain DATA an app's primitives emit) into a
// host DOM node. This is the ONE place DOM is created. Primitives return specs,
// never nodes, so the app compartment can never reach the host realm through a
// returned node's `.ownerDocument` (the sandbox invariant). `style:{}` is
// resolved here, host-side, against the active window's emotion css.
function isElementSpec(v: unknown): v is ElementSpec {
  // Probe the _pcui discriminant via the narrowest structural type covering it.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return typeof v === "object" && v !== null && (v as { _pcui?: string })._pcui === "el";
}

// App() returns arbitrary data across the SES membrane, so realize must treat
// every spec's `tag` as untrusted: a forged spec must not be able to create a
// script / navigation / unsandboxed-external-load element. Denied tags render as
// an inert <div>. Custom elements (cb-*) and ordinary content/form tags pass
// through.
const DENIED_TAGS = new Set([
  "script", "iframe", "object", "embed", "link", "style", "meta", "base",
  "frame", "frameset", "form", "input[type=image]",
]);

// `scope` is the per-mount style scope (an emotion `css()` — the contract's
// CssScope). It is threaded EXPLICITLY through realize and every recursive
// helper (and captured by the reactive child slot below), so a Box's `style:{}`
// always resolves against the right window's emotion instance — even when the
// slot re-runs LATER on a signal change, outside the synchronous render pass.
// (This replaces the old active-emotion ambient global + the "activeCss called
// outside a window render scope" bug class it caused.)
export function realize(spec: unknown, scope: CssScope): Node {
  // Solid's automatic JSX runtime wraps a component's `children` in a lazy
  // getter function (for reactivity). Resolve it the way Solid's own `insert`
  // does — call it and realize the result — rather than stringifying it.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  if (typeof spec === "function") return realize((spec as () => unknown)(), scope);
  if (isElementSpec(spec)) {
    let tag = String(spec.tag);
    if (DENIED_TAGS.has(tag.toLowerCase())) {
      console.warn(`[pc-ui] refusing to realize <${tag}> — rendered inert <div>`);
      tag = "div";
    }
    const el = document.createElement(tag);
    const cls = classFor(spec, scope);
    if (cls) el.setAttribute("class", cls);
    // The host-realm primitive impl applies native attrs, wires projected
    // events (sanitized — no DOM `target` leaks), builds NativeSelect options,
    // runs Canvas draw / FileInput wiring, and hands out the BoxController.
    applyElementSpec(el, spec);
    appendChildren(el, spec.children, scope);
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

function classFor(spec: ElementSpec, scope: CssScope): string | undefined {
  const styleClass = spec.style ? scope(resolveStyle(spec.style)) : undefined;
  if (styleClass && spec.class) return `${styleClass} ${spec.class}`;
  return styleClass ?? spec.class;
}

function appendChildren(parent: Node, children: unknown, scope: CssScope): void {
  if (children == null || children === false) return;
  if (typeof children === "function") {
    // A FUNCTION child is a reactive binding (a `() => …` expression / signal
    // accessor / Solid For/Show output). Give it its own reactive slot: a marker
    // text node anchors the slot end (so insert manages only THIS child's nodes,
    // not the whole parent — markerless insert clobbers static siblings), and
    // insert defers the accessor into its own render-effect so the signals it
    // reads re-run only this binding.
    const marker = parent.appendChild(document.createTextNode(""));
    // children is narrowed to function above; cast to the callable shape.
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const childFn = children as () => unknown;
    // Per-slot keyed-node cache: when this binding resolves to an ARRAY of specs
    // carrying `key`s, reuse the realized node for a key across re-renders so the
    // node keeps its identity (insert's reconcileArrays then MOVES it on reorder
    // rather than rebuilding). Lets a list animate enter/leave + survive a drag.
    // Each item is realized inside its OWN createRoot (see toKeyedInsertable) so
    // its reactive bindings survive the parent re-render; the cache holds that
    // root's dispose to clean it up on eviction.
    //
    // `scope` is closed over by `resolve`, so when the insert effect re-runs
    // LATER (on a signal change, outside the synchronous render pass), realize()
    // still resolves any style:{} against this window's emotion instance — no
    // ambient global, no capture-and-rewrap dance.
    const keyedCache = new Map<string, KeyedEntry>();
    const resolve = (): unknown => toKeyedInsertable(childFn(), keyedCache, scope);
    insert(parent, resolve, marker);
    return;
  }
  if (Array.isArray(children)) {
    for (const c of children) appendChildren(parent, c, scope);
    return;
  }
  parent.appendChild(realize(children, scope));
}

// Map a reactive binding's CURRENT value to something Solid's `insert` can
// reconcile: specs → realized Nodes (recursively, incl. their own reactive
// children), arrays → mapped, nested accessors → resolved, primitives →
// passthrough (insert makes a text node). Runs inside insert's effect per change.
function toInsertable(v: unknown, scope: CssScope): unknown {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  if (typeof v === "function") return toInsertable((v as () => unknown)(), scope);
  if (Array.isArray(v)) return v.map((item) => toInsertable(item, scope));
  if (isElementSpec(v)) return realize(v, scope);
  return v;
}

// A keyed list item's realized node + the dispose for the reactive root that
// owns its bindings (so eviction tears the bindings down — no leak).
interface KeyedEntry {
  node: Node;
  dispose: () => void;
}

// A spec's list-reconcile identity (the JSX `key`), or null if unkeyed.
function keyOf(item: unknown): string | null {
  return isElementSpec(item) && typeof item.key === "string" ? item.key : null;
}

// Like toInsertable, but an ARRAY of KEYED specs is reconciled against `cache`:
// a key already in the cache REUSES its node (keeping its DOM position AND its
// live reactive bindings); a new key is realized inside its OWN createRoot and
// cached; a departed key is evicted — its root disposed, then insert's
// reconcileArrays removes its node. Stable node identities are what let insert
// MOVE existing nodes on reorder instead of rebuilding — the basis for list
// enter/leave animation + drag-reorder survival.
//
// The createRoot is ESSENTIAL: realize() runs inside the list's insert render
// effect, so any reactive computation it creates (a widget's createEffect, a
// reactive child slot) would be owned by that effect and DISPOSED the next time
// the list re-renders — silently freezing a reused item's bindings. A detached
// root per item gives those bindings a lifetime tied to the KEY, not the list
// render, so they keep updating until the key leaves. Unkeyed items fall back to
// toInsertable (fresh each pass), so non-keyed lists are unchanged.
function toKeyedInsertable(v: unknown, cache: Map<string, KeyedEntry>, scope: CssScope): unknown {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  if (typeof v === "function") return toKeyedInsertable((v as () => unknown)(), cache, scope);
  if (Array.isArray(v)) {
    const seen = new Set<string>();
    const out = v.map((item) => {
      const key = keyOf(item);
      if (key == null) return toInsertable(item, scope);
      seen.add(key);
      const existing = cache.get(key);
      if (existing) return existing.node;
      let node: Node = document.createTextNode("");
      const dispose = createRoot((d: () => void) => {
        node = realize(item, scope);
        return d;
      });
      cache.set(key, { node, dispose });
      return node;
    });
    // Evict departed keys: dispose the item's root, then drop it (insert's
    // reconcileArrays removes the orphaned node). Deleting the current key during
    // Map iteration is well-defined, so no snapshot is needed.
    for (const [k, entry] of cache) {
      if (!seen.has(k)) {
        entry.dispose();
        cache.delete(k);
      }
    }
    return out;
  }
  if (isElementSpec(v)) return realize(v, scope);
  return v;
}

// Mount an app's widget tree into a shadow root with its emotion scope.
// `appRoot` is the app's `App` (or a thunk calling it): it runs in the app
// compartment and returns an INERT spec; `realize` (host-realm) turns that spec
// into DOM. The window's `css` is threaded to realize() as the explicit style
// scope so each spec's style:{} resolves against this window's emotion instance.
export function mountWidget(
  appRoot: () => unknown,
  shadowRoot: ShadowRoot,
  css: CssScope,
): () => void {
  // Spec §"Sandbox failure modes" row 3: the Solid root running an app's tree
  // has an error boundary at the top. A throw can happen long AFTER the first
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
  // realize threads `css` (this window's scope) explicitly, so the Reload
  // (reset) rebuild — which runs later, outside the synchronous render pass —
  // still resolves style:{} against this window's emotion instance: `css` is
  // closed over by buildTree, not read from an ambient global.
  const buildTree = (): Node => {
    try {
      return realize(appRoot(), css);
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
        const node = buildTree();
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
  const dispose = render(treeBuilder, shadowRoot) ?? (() => {});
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
  // Float above the taskbar — matches v1 cb-menu.css z-index:110000 so
  // menus/context-menus/dialogs paint over the bar. The Start menu is the sole
  // exception: desktop-shell.ts overrides the layer z to var(--z-modal) (800,
  // below --z-taskbar 1000) so it emerges from behind the bar as in v1.
  layer.style.cssText = "position:fixed;left:0;top:0;z-index:110000;";
  // A floater has no per-window scope, so its style:{} resolves against the
  // global (head) emotion instance — passed explicitly as the realize scope.
  const node = realize(spec, globalCss);
  layer.appendChild(node);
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
