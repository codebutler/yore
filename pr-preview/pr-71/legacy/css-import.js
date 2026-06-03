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
function absolutizeUrls(cssText, base) {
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

export function importCss(metaUrl, relPath) {
  const url = new URL(relPath, metaUrl).href;
  let promise = cache.get(url);
  if (!promise) {
    promise = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`importCss ${url}: ${res.status}`);
      const sheet = new CSSStyleSheet();
      await sheet.replace(absolutizeUrls(await res.text(), url));
      return sheet;
    })();
    cache.set(url, promise);
  }
  return promise;
}
