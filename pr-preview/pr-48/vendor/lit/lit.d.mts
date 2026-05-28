// Type-side companion for lit.mjs. Bundled .mjs ships // @ts-nocheck,
// so without this sibling .d.ts the exports default to `any`.

export { LitElement, html, css, nothing, render } from "lit";
export { ref, createRef } from "lit/directives/ref.js";
export { repeat } from "lit/directives/repeat.js";
export { classMap } from "lit/directives/class-map.js";
export { when } from "lit/directives/when.js";
