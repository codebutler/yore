import { ErrorBoundary, createRoot } from "solid";
import { globalCss } from "./global-emotion.ts";
import { applyElementSpec, makeController } from "./primitives-impl.ts";
import { effect, memo, createComponent, insert, spread, mergeProps, render } from "./renderer-instance.ts";
import { createReconciler, type CssScope } from "/js/shared/render/reconciler.ts";
import type { ElementSpec } from "/js/ui/primitives.ts";
import type { NodeOps, FloatHandle, ChromeHandle } from "/js/platform/contract/renderer.ts";

// Host-realm rendering. The single Solid universal renderer lives in
// renderer-instance.ts (so primitives-impl.ts can reach `effect` without a
// cycle); this module owns realize() / mountWidget() / mountInBody(). The app
// compartment never imports either — it builds its widget tree by calling the
// host-instantiated pc-ui primitives (which run here, host-side), so all
// reactivity is created in the host's single Solid instance.
export { effect, memo, createComponent, insert, spread, mergeProps };

// The DOM node-ops the agnostic reconciler calls — the five leaf mutations that
// touch real DOM. Swapping these (NodeOps<N>) is how a non-DOM backend reuses the
// SAME reconciler (reconciler.ts). createElement/createText always yield
// HTMLElement/Text at runtime; the instanceof guards narrow Node→Element/
// HTMLElement for the typed ops (and satisfy strict TS without a cast).
const domNodeOps: NodeOps<Node> = {
  createElement: (tag: string): Node => document.createElement(tag),
  createText: (value: string): Node => document.createTextNode(value),
  setClass: (node: Node, cls: string): void => {
    if (node instanceof Element) node.setAttribute("class", cls);
  },
  appendChild: (parent: Node, child: Node): void => {
    parent.appendChild(child);
  },
  applyElementSpec: (node: Node, spec: ElementSpec): void => {
    if (node instanceof HTMLElement) applyElementSpec(node, spec);
  },
};

// The DOM reconciler: domNodeOps + Solid's insert/createRoot (the DOM-bound
// reactive ops from the universal renderer instance). realize() is the ONE place
// the inert scene becomes DOM — primitives return specs, never nodes, so the app
// compartment can never reach the host realm through a returned node's
// `.ownerDocument` (the sandbox invariant). style:{} is resolved against the
// per-mount scope threaded into realize().
const dom = createReconciler<Node>(domNodeOps, { insert, createRoot });

/** Materialize an inert spec into a host node, resolving style:{} against `scope`. */
export const realize = dom.realize;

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
// `z` is the stacking z-index for the float layer — the CALLER supplies it from
// the WM (the single z-authority: popupZ() for menus/toasts/popovers). This
// primitive holds no opinion about z; it never hardcodes a magic value.
// Host-realm; the layer is fixed-positioned above windows.
export function mountInBody(spec: unknown, z: number): FloatHandle {
  const layer = document.createElement("div");
  layer.dataset.pcuiFloat = "";
  layer.style.cssText = `position:fixed;left:0;top:0;z-index:${z};`;
  // A floater has no per-window scope, so its style:{} resolves against the
  // global (head) emotion instance — passed explicitly as the realize scope.
  // Realize under a createRoot OWNER so the floater's reactive effects + their
  // onCleanup are disposed on dispose() — without it, a menu/popover that mounts
  // and unmounts repeatedly leaks an effect every open (RF-9).
  let disposeRoot: () => void = () => {};
  const node = createRoot((d) => {
    disposeRoot = d;
    return realize(spec, globalCss);
  });
  layer.appendChild(node);
  document.body.appendChild(layer);
  // contentBox: the realized styled child. Emotion &[data-state] selectors live on
  // this element; data-state must be set there, not on the wrapper. The caller
  // drives both through opaque BoxHandles — no realized node crosses out.
  const contentEl = (layer.firstElementChild instanceof HTMLElement ? layer.firstElementChild : layer);
  return {
    box: makeController(layer),
    contentBox: makeController(contentEl),
    dispose: () => {
      disposeRoot();
      if (layer.parentNode) layer.parentNode.removeChild(layer);
    },
  };
}

// Mount a host-chrome compartment's inert spec as a body-level layer (taskbar /
// start-menu / desktop). The DOM realization + appendChild + the named-slot
// surgery (the taskbar's clock compartment fills [data-clock-slot]) all stay
// HERE, so the agnostic boot drives chrome through the opaque ChromeHandle and
// never touches a realized node. Realizes against the global (head) emotion scope.
export function mountChrome(spec: unknown): ChromeHandle {
  // Realize under createRoot OWNERS so chrome reactive effects (the taskbar's
  // per-button createEffect bindings, the clock's tick-driven children, …) + their
  // onCleanup are owned + disposed on dispose() — bare realize() runs them with no
  // owner, leaking them + tripping Solid's "computation created outside a root"
  // warning (RF-9). The slot mount (clock into the taskbar) gets its own owner,
  // torn down alongside the chrome.
  const disposers: Array<() => void> = [];
  const node = createRoot((d) => {
    disposers.push(d);
    return realize(spec, globalCss);
  });
  if (node instanceof Node) document.body.appendChild(node);
  return {
    mountIntoSlot: (slotSelector: string, slotSpec: unknown): void => {
      if (!(node instanceof Element)) return;
      const slot = node.querySelector(slotSelector);
      if (!slot) return;
      const slotNode = createRoot((d) => {
        disposers.push(d);
        return realize(slotSpec, globalCss);
      });
      if (slotNode instanceof Node) slot.replaceWith(slotNode);
    },
    dispose: (): void => {
      for (const d of disposers) d();
      if (node instanceof Node && node.parentNode) node.parentNode.removeChild(node);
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
