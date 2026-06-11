// Re-export surface for js/markdown.js. `marked.parse(md)` turns a
// markdown string into an HTML string synchronously (GFM on by default:
// tables, fenced code, task lists, autolinks). We render the result into a
// sandboxed iframe, so raw-HTML passthrough can't execute — no sanitizer
// is bundled here. Built into vendor/marked/marked.mjs by vendor/build.sh.

export { marked } from "marked";
