// The agnostic reconciler — materializes an inert ElementSpec scene into host
// nodes WITHOUT touching the DOM directly. Every primitive mutation goes through
// an injected NodeOps<N> (createElement/createText/setClass/appendChild/
// applyElementSpec) and the reactive bindings through injected ReactiveOps<N>
// (Solid's insert + createRoot). The DOM target instantiates this with its own
// NodeOps<Node> (js/platform/dom/renderer/renderer.ts); a non-DOM backend
// supplies its own ops and reuses this exact logic. A stub NodeOps renders a
// fake-node scene in reconciler.test.ts — the structural proof that realize is
// backend-agnostic (F1: realize no longer fuses the reconciler with DOM
// leaf-ops; F8: the node type N + its ops are parameters).
import type { ElementSpec } from "/js/ui/primitives.ts";
import type { StyleObject, StyleValue } from "/js/ui/types.ts";
import type { NodeOps } from "/js/platform/contract/renderer.ts";

/** The per-mount style scope handed to realize — resolves a StyleObject to a
 *  class handle (DOM target: an emotion `css()`). A generic render concept, not a
 *  platform contract type; the DOM target supplies its emotion instance as one. */
export type CssScope = (style: object) => string;

/** Solid's reactive ops, bound to the target's universal renderer instance. */
export interface ReactiveOps<N> {
  /** Defer `accessor` into its own render-effect, managing nodes after `marker`. */
  insert(parent: N, accessor: () => unknown, marker: N): void;
  /** Run `fn` inside a detached reactive root; returns its disposer. */
  createRoot(fn: (dispose: () => void) => () => void): () => void;
}

/** The reconciler surface the renderer exposes. */
export interface Reconciler<N> {
  /** Materialize an inert spec (or leaf/array/thunk) into a host node, resolving
   *  each `style:{}` against the given style scope. */
  realize(spec: unknown, scope: CssScope): N;
}

function isElementSpec(v: unknown): v is ElementSpec {
  // Probe the _pcui discriminant via the narrowest structural type covering it.
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return typeof v === "object" && v !== null && (v as { _pcui?: string })._pcui === "el";
}

// App() returns arbitrary data across the SES membrane, so realize must treat
// every spec's `kind` as untrusted: a forged spec must not be able to create a
// script / navigation / unsandboxed-external-load element. Denied kinds render as
// an inert <div>. Custom elements (cb-*) and ordinary content/form kinds pass
// through.
const DENIED_KINDS = new Set([
  "script", "iframe", "object", "embed", "link", "style", "meta", "base",
  "frame", "frameset", "form", "input[type=image]",
]);

// Resolve a StyleObject's reactive thunks to their snapshot values BEFORE
// handing the object to the style scope. The type surface advertises `() =>
// value` thunks that "resolve at render time"; we evaluate each here, at the
// realize() seam (exactly "render time"), so a `() => "8px"` lands as "8px".
// Nested StyleObjects (`&:hover`, `@media …`) recurse. This is a render-time
// snapshot, not a live binding — re-resolution happens on the next realize pass.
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

// A spec's list-reconcile identity (the JSX `key`), or null if unkeyed.
function keyOf(item: unknown): string | null {
  return isElementSpec(item) && typeof item.key === "string" ? item.key : null;
}

/**
 * Build the reconciler bound to a target's node-ops + reactive-ops. The returned
 * `realize` is the ONLY way the renderer creates nodes; it recurses through
 * children and wires reactive child slots, all via the injected ops.
 */
export function createReconciler<N>(ops: NodeOps<N>, reactive: ReactiveOps<N>): Reconciler<N> {
  // A keyed list item's realized node + the dispose for the reactive root that
  // owns its bindings (so eviction tears the bindings down — no leak).
  interface KeyedEntry {
    node: N;
    dispose: () => void;
  }

  // `scope` is the per-mount style scope, threaded EXPLICITLY through realize and
  // every recursive helper (and CLOSED OVER by the reactive child slot below), so
  // a Box's style:{} resolves against the right window's scope even when the slot
  // re-runs LATER on a signal change, outside the synchronous render pass.
  function realize(spec: unknown, scope: CssScope): N {
    // Solid's automatic JSX runtime wraps a component's `children` in a lazy
    // getter function (for reactivity). Resolve it the way Solid's own `insert`
    // does — call it and realize the result — rather than stringifying it.
    // oxlint-disable-next-line typescript/consistent-type-assertions
    if (typeof spec === "function") return realize((spec as () => unknown)(), scope);
    if (isElementSpec(spec)) {
      let kind = String(spec.kind);
      if (DENIED_KINDS.has(kind.toLowerCase())) {
        console.warn(`[pc-ui] refusing to realize <${kind}> — rendered inert <div>`);
        kind = "div";
      }
      const el = ops.createElement(kind);
      const cls = classFor(spec, scope);
      if (cls) ops.setClass(el, cls);
      // The target's leaf op applies native attrs, wires projected events
      // (sanitized — no DOM `target` leaks), builds NativeSelect options, runs
      // Canvas draw / FileInput wiring, and hands out the BoxHandle.
      ops.applyElementSpec(el, spec);
      appendChildren(el, spec.children, scope);
      return el;
    }
    // Any non-spec leaf (string / number / etc.) becomes a text node; arrays are
    // flattened by appendChildren before reaching here.
    return ops.createText(spec == null ? "" : String(spec));
  }

  function appendChildren(parent: N, children: unknown, scope: CssScope): void {
    if (children == null || children === false) return;
    if (typeof children === "function") {
      // A FUNCTION child is a reactive binding (a `() => …` expression / signal
      // accessor / Solid For/Show output). Give it its own reactive slot: a
      // marker node anchors the slot end (so insert manages only THIS child's
      // nodes, not the whole parent — markerless insert clobbers static
      // siblings), and insert defers the accessor into its own render-effect so
      // the signals it reads re-run only this binding.
      const marker = ops.createText("");
      ops.appendChild(parent, marker);
      // children is narrowed to function above; cast to the callable shape.
      // oxlint-disable-next-line typescript/consistent-type-assertions
      const childFn = children as () => unknown;
      // Per-slot keyed-node cache: when this binding resolves to an ARRAY of
      // specs carrying `key`s, reuse the realized node for a key across
      // re-renders so the node keeps its identity (insert's reconcileArrays then
      // MOVES it on reorder rather than rebuilding). Lets a list animate
      // enter/leave + survive a drag. Each item is realized inside its OWN
      // createRoot (see toKeyedInsertable) so its reactive bindings survive the
      // parent re-render; the cache holds that root's dispose to clean it up on
      // eviction. `scope` is closed over by `resolve`, so a later slot re-run
      // still resolves style:{} against this window's scope.
      const keyedCache = new Map<string, KeyedEntry>();
      const resolve = (): unknown => toKeyedInsertable(childFn(), keyedCache, scope);
      reactive.insert(parent, resolve, marker);
      return;
    }
    if (Array.isArray(children)) {
      for (const c of children) appendChildren(parent, c, scope);
      return;
    }
    ops.appendChild(parent, realize(children, scope));
  }

  // Map a reactive binding's CURRENT value to something insert can reconcile:
  // specs → realized nodes (recursively, incl. their own reactive children),
  // arrays → mapped, nested accessors → resolved, primitives → passthrough
  // (insert makes a text node). Runs inside insert's effect per change.
  function toInsertable(v: unknown, scope: CssScope): unknown {
    // oxlint-disable-next-line typescript/consistent-type-assertions
    if (typeof v === "function") return toInsertable((v as () => unknown)(), scope);
    if (Array.isArray(v)) return v.map((item) => toInsertable(item, scope));
    if (isElementSpec(v)) return realize(v, scope);
    return v;
  }

  // Like toInsertable, but an ARRAY of KEYED specs is reconciled against `cache`:
  // a key already in the cache REUSES its node (keeping its position AND its live
  // reactive bindings); a new key is realized inside its OWN createRoot and
  // cached; a departed key is evicted — its root disposed, then insert's
  // reconcileArrays removes its node. Stable node identities are what let insert
  // MOVE existing nodes on reorder instead of rebuilding — the basis for list
  // enter/leave animation + drag-reorder survival.
  //
  // The createRoot is ESSENTIAL: realize() runs inside the list's insert render
  // effect, so any reactive computation it creates would be owned by that effect
  // and DISPOSED the next time the list re-renders — silently freezing a reused
  // item's bindings. A detached root per item gives those bindings a lifetime
  // tied to the KEY, not the list render. Unkeyed items fall back to toInsertable
  // (fresh each pass), so non-keyed lists are unchanged.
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
        let node: N = ops.createText("");
        const dispose = reactive.createRoot((d: () => void) => {
          node = realize(item, scope);
          return d;
        });
        cache.set(key, { node, dispose });
        return node;
      });
      // Evict departed keys: dispose the item's root, then drop it (insert's
      // reconcileArrays removes the orphaned node). Deleting the current key
      // during Map iteration is well-defined, so no snapshot is needed.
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

  return { realize };
}
