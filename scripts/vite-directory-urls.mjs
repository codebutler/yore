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

const DIRECTORY_URL = /\bnew\s+URL\s*\(\s*(["'`])([^"'`$]*\/)\1(\s*,\s*import\.meta\.url\s*\))/g;

/**
 * Inserts `/* @vite-ignore *\/` before every `new URL("<dir>/", import.meta.url)`
 * literal in [code]. Returns null when there is none. Lines and columns before
 * each literal are unchanged.
 */
export function markDirectoryUrls(code) {
  if (!code.includes("import.meta.url")) return null;
  let changed = false;
  const out = code.replace(DIRECTORY_URL, (_, quote, path, tail) => {
    changed = true;
    return `new URL(/* @vite-ignore */ ${quote}${path}${quote}${tail}`;
  });
  return changed ? out : null;
}
