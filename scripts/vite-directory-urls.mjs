// Vite's dev server rewrites `new URL("<path>", import.meta.url)` to the URL
// it serves the file at (its `vite:asset-import-meta-url` plugin). For a
// DIRECTORY that loses the trailing slash — "../../css/" becomes "/css", and
// the site root becomes "/@fs/<absolute path>" — so `new URL("x", base)`
// then resolves beside the directory instead of inside it: Scribe's stdlib
// fetched sdk/wren/stdlib/json-parser.wren one level too high and 404ed.
//
// The browser resolves these URLs correctly by itself, since every module
// is served at its own path. So mark each directory literal with Vite's
// documented `/* @vite-ignore */` and leave it to the browser. File URLs
// (workers, wasm, samples) keep Vite's handling.
//
// A TEMPLATE with a substitution is the same trap from the other side: Vite
// turns `new URL(\`../../../${path}\`, import.meta.url)` into a lookup in a
// glob of `../../../*`, which holds only that directory's own files, so a
// `path` with a slash in it ("vendor/wren-docs/src/wren_core.c") is not a
// key, the URL becomes ".../undefined" and the fetch 404s (the Wren language
// service's library under `bun run dev`). The glob also imports every file
// it lists. The browser resolves the template correctly, so it is marked too.

const DIRECTORY_URL = /\bnew\s+URL\s*\(\s*(["'`])([^"'`$]*\/)\1(\s*,\s*import\.meta\.url\s*\))/g;

/**
 * Inserts `/* @vite-ignore *\/` before every `new URL("<dir>/", import.meta.url)`
 * literal in [code]. Returns null when there is none. Lines and columns before
 * each literal are unchanged.
 */
/** @param {string} code */
export function markDirectoryUrls(code) {
  if (!code.includes("import.meta.url")) return null;
  const out = code.replace(
    DIRECTORY_URL,
    (_, /** @type {string} */ quote, /** @type {string} */ path, /** @type {string} */ tail) => {
      return `new URL(/* @vite-ignore */ ${quote}${path}${quote}${tail}`;
    },
  );
  return out !== code ? out : null;
}

const TEMPLATE_URL = /\bnew\s+URL\s*\(\s*(`[^`]*\$\{[^`]*`)(\s*,\s*import\.meta\.url\s*\))/g;

/**
 * Inserts `/* @vite-ignore *\/` before every `new URL(\`…${…}…\`, import.meta.url)`
 * template (one with a substitution) in [code]. Returns null when there is none.
 */
/** @param {string} code */
export function markTemplateUrls(code) {
  if (!code.includes("import.meta.url")) return null;
  const out = code.replace(
    TEMPLATE_URL,
    (_, /** @type {string} */ template, /** @type {string} */ tail) => {
      return `new URL(/* @vite-ignore */ ${template}${tail}`;
    },
  );
  return out !== code ? out : null;
}
