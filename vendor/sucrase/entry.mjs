// Sucrase entry — re-exports the `transform` function used by sw.js
// to transpile .ts/.tsx requests on the fly. Bundled by
// vendor/build.sh into vendor/sucrase/sucrase.mjs.
export { transform } from "sucrase";
