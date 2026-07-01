// Re-export surface for sdk/gui/reactive.ts. We use ONLY Solid's renderer-
// agnostic reactive core — the fine-grained graph (signals/memos/effects), the
// ownership tree (roots + onCleanup for automatic disposal), and the keyed list
// reconciler (mapArray). NONE of solid-js/web or JSX: our fluent builder owns
// the DOM and calls these primitives directly, exactly as Solid's compiler
// output would. Bundled --target=browser by vendor/build.sh, so the bundle
// carries the real client reactive graph (the `node` export condition would
// resolve to the SSR stub, whose reactivity is a no-op); the SSR serializer
// (seroval) is never reached from here.

export {
  createSignal,
  createMemo,
  createComputed,
  createRenderEffect,
  createEffect,
  createRoot,
  onCleanup,
  getOwner,
  runWithOwner,
  batch,
  untrack,
  mapArray,
} from "solid-js";
