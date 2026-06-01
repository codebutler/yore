// Solid surface for pc-ui-dom. Core reactivity + control flow, the
// UNIVERSAL renderer factory (so the same widget code can target a
// canvas backend later), and the automatic jsx-runtime entrypoints.
export {
  createSignal, createEffect, createMemo, createRoot, onCleanup, onMount,
  createContext, useContext, untrack, batch,
} from "solid-js";
export { For, Show, Index, Switch, Match, ErrorBoundary } from "solid-js";
export { createRenderer } from "solid-js/universal";
export { jsx, jsxs, Fragment } from "solid-js/h/jsx-runtime";
