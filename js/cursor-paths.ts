// Absolute-resolve the custom cursor URLs so they survive subpath hosting.
//
// css/cursors.css declares `--cursor-*: url('../img/cursors/...') <hotspot>,
// <keyword>`. A relative url() inside a custom property resolves against the
// base URL of wherever `var()` is *consumed*. That base is correct only for
// rules inside cursors.css itself (a real <link> sheet); it is the *document*
// base — which drops the subpath — for both:
//   • inline `el.style.cursor = 'var(--cursor-X)'` (a handful of apps), and
//   • every `cursor: var(--cursor-X)` rule in an app stylesheet, because those
//     load through importCss as *constructed* sheets, which have no base URL
//     of their own (~135 such rules across the apps).
// So hosted under a subpath (e.g. https://yore.computer/ or a GitHub project subpath) `../img/...`
// resolves to `/img/...`, the cursor SVG 404s, and the OS arrow shows through
// in every app. (Icon masks dodge this only because `var(--icon)` is consumed
// inside icons.css itself.)
//
// Fix: read cursors.css once, rewrite its relative url()s to absolute against
// the sheet's own URL, and adopt an override sheet that re-declares the
// `--cursor-*` variables. Absolute URLs resolve identically wherever var() is
// consumed, so every cursor is stable across hosting paths and browsers.

let done = false;

function absolutize(value: string, base: string | URL) {
  return value.replace(
    /url\(\s*(['"]?)([^'")]+)\1\s*\)/g,
    (m: string, quote: string, ref: string) => {
      const target = ref.trim();
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(target)) return m;
      try {
        return `url(${quote}${new URL(target, base).href}${quote})`;
      } catch {
        return m;
      }
    },
  );
}

// Locate cursors.css among the document's sheets, descending into the
// @import children of css/main.css. Guards against cross-origin rule access.
function findCursorsSheet() {
  const seen = new Set<CSSStyleSheet>();
  const scan = (sheet: CSSStyleSheet | null): CSSStyleSheet | null => {
    if (!sheet || seen.has(sheet)) return null;
    seen.add(sheet);
    let rules;
    try {
      rules = sheet.cssRules;
    } catch {
      return null;
    }
    if (sheet.href && sheet.href.endsWith("css/cursors.css") && rules.length) return sheet;
    for (const rule of rules) {
      if (rule instanceof CSSImportRule && rule.styleSheet) {
        const found = scan(rule.styleSheet);
        if (found) return found;
      }
    }
    return null;
  };
  for (const sheet of document.styleSheets) {
    const found = scan(sheet);
    if (found) return found;
  }
  return null;
}

// Reproduce just the `--cursor-*` declarations of a style rule, with their
// url()s absolutized. Returns '' for rules that declare none (e.g. the
// `cursor: var(--cursor-X)` usage rules), so the override stays minimal.
function cursorDecls(styleRule: CSSStyleRule, base: string) {
  const style = styleRule.style;
  let body = "";
  for (let i = 0; i < style.length; i++) {
    const prop = style[i];
    if (!prop.startsWith("--cursor")) continue;
    body += `${prop}:${absolutize(style.getPropertyValue(prop), base)};`;
  }
  return body ? `${styleRule.selectorText}{${body}}` : "";
}

function apply() {
  if (done) return true;
  const sheet = findCursorsSheet();
  // findCursorsSheet only returns sheets with a truthy href.
  if (!sheet || !sheet.href) return false;
  const base = sheet.href;
  let css = "";
  for (const rule of sheet.cssRules) {
    if (rule instanceof CSSStyleRule) {
      css += cursorDecls(rule, base);
    } else if (rule instanceof CSSMediaRule) {
      // prefers-color-scheme: dark variants
      let inner = "";
      for (const sub of rule.cssRules) {
        if (sub instanceof CSSStyleRule) inner += cursorDecls(sub, base);
      }
      if (inner) css += `@media ${rule.media.mediaText}{${inner}}`;
    }
  }
  done = true;
  if (!css) return true; // nothing relative to rewrite
  const override = new CSSStyleSheet();
  override.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, override];
  return true;
}

// The css/main.css @import that pulls in cursors.css may still be parsing
// when boot runs; try now, then poll a bounded number of frames.
export function installCursorPaths() {
  if (apply()) return;
  let tries = 0;
  const tick = () => {
    if (apply() || ++tries > 120) return;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
