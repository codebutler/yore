// Re-export surface for @emotion/css — the framework-agnostic flavor of
// emotion that returns a class name + auto-inserts the CSS into a sheet.
// No React. We use it inside pc-ui-dom widget impls to turn a recipe's
// resolved style object into a usable className.
//
// pc apps live inside cb-body shadow roots; rules inserted into
// document.head don't apply through the boundary. So we DON'T use the
// default css() (which targets document.head) — instead pc-ui-dom
// creates a per-window cache with `container = shadowRoot` via
// createCache, then derives a per-window `css` via createInstance.
//
// Bundled into vendor/emotion/emotion.mjs by vendor/build.sh.

import createCache from "@emotion/cache";
import createInstance from "@emotion/css/create-instance";

export { createCache, createInstance };
