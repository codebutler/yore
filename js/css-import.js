// Cross-browser shim for `import sheet from './x.css' with { type: 'css' }`.
// Safari doesn't accept the CSS module type attribute yet; this fetches the
// file and builds an equivalent constructable CSSStyleSheet. Per-URL cached,
// so multi-window apps and repeated imports share one sheet.
//
// A constructed stylesheet has no location of its own, so the browser
// resolves relative `url(...)` references against the *document* base URL —
// not the CSS file. That silently breaks every asset reference when the app
// is hosted under a subpath (e.g. `/pc/` on a GitHub project page); at the
// root it only "works" because `../`-paths clamp back to `/`. A real <link>
// (or a native CSS-module import) resolves `url()` against the stylesheet's
// own URL. We reproduce that here by rewriting relative url()s to absolute
// against the fetched file's URL before handing the text to replace().

const cache = new Map();

// Rewrite relative `url(...)` references to absolute, resolved against `base`
// (the stylesheet's own URL). Already-absolute refs are left untouched:
// any `scheme:` (data:, blob:, http:, https:), protocol-relative `//`,
// root-absolute `/`, and `#fragment` (in-document SVG paint/filter refs).
export function absolutizeUrls(cssText, base) {
  return cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (match, quote, ref) => {
    const target = ref.trim();
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(target)) return match;
    let abs;
    try {
      abs = new URL(target, base).href;
    } catch {
      return match;
    }
    return `url(${quote}${abs}${quote})`;
  });
}

const textCache = new Map();

// Fetch + absolutize a CSS file's raw text (shared by importCss and
// importCssLayered below) — cached per URL, independent of the sheet cache
// so the two helpers don't duplicate fetches for the same file.
function fetchCssText(metaUrl, relPath) {
  const url = new URL(relPath, metaUrl).href;
  let promise = textCache.get(url);
  if (!promise) {
    promise = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`importCss ${url}: ${res.status}`);
      return absolutizeUrls(await res.text(), url);
    })();
    textCache.set(url, promise);
  }
  return promise;
}

export function importCss(metaUrl, relPath) {
  const url = new URL(relPath, metaUrl).href;
  let promise = cache.get(url);
  if (!promise) {
    promise = (async () => {
      const sheet = new CSSStyleSheet();
      await sheet.replace(await fetchCssText(metaUrl, relPath));
      return sheet;
    })();
    cache.set(url, promise);
  }
  return promise;
}

// Same as importCss, but wraps the file's rules in a named `@layer` so a
// separately-adopted stylesheet that declares (and thus outranks) that layer
// name can win the cascade over this file's otherwise-unlayered rules,
// without needing `!important` anywhere. Used ONLY for toolkit windows (see
// js/app-styles.js `layeredBaseSheets()`, which layers cb-table.css through
// this helper, base.css/icons.css through js/base-sheet.js's own layered
// variants, and its own embedded window-body sheet through
// `layeredWindowBodySheet()`) — classic apps keep importing these files
// unlayered via `importCss` above, unaffected. None of base.css/icons.css/
// window-body/cb-table.css declare their own `@layer`, `@import`, or
// `@charset` (verified — those are order-sensitive at-rules that would need
// to precede the wrapper), so this is a safe wholesale wrap.
// Per-file cached (independent of importCss's cache — a different sheet).
const layeredCache = new Map();
export function importCssLayered(metaUrl, relPath, layerName) {
  const url = new URL(relPath, metaUrl).href;
  const key = `${layerName} ${url}`;
  let promise = layeredCache.get(key);
  if (!promise) {
    promise = (async () => {
      const text = await fetchCssText(metaUrl, relPath);
      const sheet = new CSSStyleSheet();
      await sheet.replace(`@layer ${layerName} {\n${text}\n}`);
      return sheet;
    })();
    layeredCache.set(key, promise);
  }
  return promise;
}
