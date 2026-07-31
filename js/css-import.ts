// Cross-browser shim for `import sheet from './x.css' with { type: 'css' }`.
// Safari doesn't accept the CSS module type attribute yet; this fetches the
// file and builds an equivalent constructable CSSStyleSheet. Per-URL cached,
// so multi-window apps and repeated imports share one sheet.
//
// A constructed stylesheet has no location of its own, so the browser
// resolves relative `url(...)` references against the *document* base URL —
// not the CSS file. That silently breaks every asset reference when the app
// is hosted under a subpath (e.g. https://yore.computer/ or a GitHub project subpath); at the
// root it only "works" because `../`-paths clamp back to `/`. A real <link>
// (or a native CSS-module import) resolves `url()` against the stylesheet's
// own URL. We reproduce that here by rewriting relative url()s to absolute
// against the fetched file's URL before handing the text to replace().

const cache = new Map();

// Rewrite relative `url(...)` references to absolute, resolved against `base`
// (the stylesheet's own URL). Already-absolute refs are left untouched:
// any `scheme:` (data:, blob:, http:, https:), protocol-relative `//`,
// root-absolute `/`, and `#fragment` (in-document SVG paint/filter refs).
export function absolutizeUrls(cssText: string, base: string | URL) {
  return cssText.replace(
    /url\(\s*(['"]?)([^'")]+)\1\s*\)/g,
    (match: string, quote: string, ref: string) => {
      const target = ref.trim();
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(target)) return match;
      let abs;
      try {
        abs = new URL(target, base).href;
      } catch {
        return match;
      }
      return `url(${quote}${abs}${quote})`;
    },
  );
}

const textCache = new Map();

// Fetch + absolutize a CSS file's raw text — cached per URL, independent of
// the sheet cache so repeated imports of the same file don't duplicate
// fetches.
function fetchCssText(metaUrl: string | URL, relPath: string | URL) {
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

export function importCss(metaUrl: string | URL, relPath: string | URL) {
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

// A named-`@layer`-wrapped variant of importCss used to live here
// (`importCssLayered`) for js/app-styles.js's `layeredBaseSheets()` to wrap
// yore-table.css/scrollbar.css through — both are now embedded verbatim text
// (js/app-styles.js's `layeredCbTableSheet()`, js/base-sheet.js's
// `layeredScrollbarSheet()`, mirroring base.css/icons.css's own
// `layeredBaseSheet()`/`layeredIconsSheet()`), so no caller needs a
// fetch-then-wrap helper anymore. If a future real `css/` file needs the
// same `@layer`-wrap-on-fetch treatment, reintroduce it here (build the
// sheet the same way `importCss` does below, then wrap the text in
// `@layer ${layerName} { … }` before `sheet.replace()`).
