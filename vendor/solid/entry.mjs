// Re-export surface for Solid-flavored apps (e.g. js/apps/clock-solid/).
//
// Solid is a fine-grained reactive UI library: components are functions
// that run ONCE (no re-render), reactivity flows through signals
// (createSignal) and effects (createEffect). Templates use `solid-js/html`
// — a tagged-template entry point that gives HTML-shaped markup without a
// build step. Function-as-child / function-as-attr in a template marks a
// reactive boundary, similar in spirit to Van's function-children.
//
// Bundled into vendor/solid/solid.mjs by vendor/build.sh.

import {
  createSignal,
  createEffect,
  createMemo,
  createRoot,
  onCleanup,
  onMount,
  untrack,
} from "solid-js";
import { render, For, Show, Index } from "solid-js/web";
import { createMutable, createStore, produce } from "solid-js/store";
import { createRenderer } from "solid-js/universal";
import html from "solid-js/html";

export {
  createSignal,
  createEffect,
  createMemo,
  createRoot,
  onCleanup,
  onMount,
  untrack,
  render,
  For,
  Show,
  Index,
  createMutable,
  createStore,
  produce,
  createRenderer,
  html,
};
