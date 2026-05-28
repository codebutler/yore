// Type-side companion for solid.mjs. Bundled .mjs ships // @ts-nocheck,
// so without this sibling .d.ts the exports default to `any`.

export {
  createSignal,
  createEffect,
  createMemo,
  onCleanup,
  onMount,
  untrack,
} from "solid-js";
export { render, For, Show, Index } from "solid-js/web";
export { default as html } from "solid-js/html";
