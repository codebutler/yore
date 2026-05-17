// Cross-browser shim for `import sheet from './x.css' with { type: 'css' }`.
// Safari doesn't accept the CSS module type attribute yet; this fetches the
// file and builds an equivalent constructable CSSStyleSheet. Per-URL cached,
// so multi-window apps and repeated imports share one sheet.

const cache = new Map();

export function importCss(metaUrl, relPath) {
  const url = new URL(relPath, metaUrl).href;
  let promise = cache.get(url);
  if (!promise) {
    promise = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`importCss ${url}: ${res.status}`);
      const sheet = new CSSStyleSheet();
      await sheet.replace(await res.text());
      return sheet;
    })();
    cache.set(url, promise);
  }
  return promise;
}
