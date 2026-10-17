// Relative `url(...)` references in CSS text embedded as a string resolve
// against the document, not the file the text came from. That breaks every
// asset reference when the app is hosted under a subpath. `absolutizeUrls`
// rewrites them against the file's own URL, as a real <link> would.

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
