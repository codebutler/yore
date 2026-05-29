// Re-export surface for lightningcss-wasm. Replaces our prior
// css-tree dependency for value parsing.
//
// We export the browser-targeted bundle (default export of the
// lightningcss-wasm package). It uses `fetch()` to load the .wasm,
// which works in both browsers AND bun (bun's fetch handles
// `file://` URLs natively).
//
// API surface our adapter uses:
//   default()           — async init (loads + instantiates the wasm)
//   transform(opts)     — sync after init: parses a CSS stylesheet and
//                         calls visitor callbacks with typed Property
//                         values. We don't transform output text; the
//                         visitor is our extraction mechanism.

export { default as init, transform, transformStyleAttribute } from "lightningcss-wasm";
