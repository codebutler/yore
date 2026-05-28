// Re-export surface for Lit-flavored apps (e.g. js/apps/clock-lit/).
//
// Lit is a custom-elements + reactive-properties + tagged-template
// renderer. `LitElement` is the base class — set `static properties`,
// override `render()` to return an `html\`...\`` template, the element
// re-renders when any reactive property changes.
//
// Apps that need to live in pc's existing cb-body shadow root should
// override `createRenderRoot() { return this; }` so the element renders
// into light DOM — the cb-body shadow is the scope, and the existing
// app style.css adopts there per the project convention.
//
// Bundled into vendor/lit/lit.mjs by vendor/build.sh.

import { LitElement, html, css, nothing, render } from "lit";
import { ref, createRef } from "lit/directives/ref.js";
import { repeat } from "lit/directives/repeat.js";
import { classMap } from "lit/directives/class-map.js";
import { when } from "lit/directives/when.js";

export { LitElement, html, css, nothing, render, ref, createRef, repeat, classMap, when };
