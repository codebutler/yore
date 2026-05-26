// Absolute-resolve the custom cursor URLs so they survive subpath hosting.
//
// css/cursors.css declares `--cursor-*: url('../img/cursors/...') <hotspot>,
// <keyword>`. A relative url() inside a custom property is resolved against
// the *consumer's* base URL — the stylesheet for in-sheet `cursor: var(...)`
// rules, but the *document* base for the inline `el.style.cursor =
// 'var(--cursor-X)'` usages this project uses throughout. Hosted under a
// subpath (e.g. `/pc/` on a GitHub project page) the document-base case
// resolves `../img/...` to `/img/...` — the subpath is dropped, the cursor
// 404s, and the OS arrow shows through. (Icon masks avoid this because
// `var(--icon)` is only ever consumed inside icons.css itself.)
//
// Fix: read cursors.css once, rewrite its relative url()s to absolute against
// the sheet's own URL, and adopt an override sheet that re-declares the
// `--cursor-*` variables. Absolute URLs resolve identically wherever var() is
// consumed, so every cursor is stable across hosting paths and browsers.

let done = false;

function absolutize(value, base) {
  return value.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, quote, ref) => {
    const target = ref.trim();
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(target)) return m;
    try { return `url(${quote}${new URL(target, base).href}${quote})`; }
    catch { return m; }
  });
}

// Locate cursors.css among the document's sheets, descending into the
// @import children of css/main.css. Guards against cross-origin rule access.
function findCursorsSheet() {
  const seen = new Set();
  const scan = (sheet) => {
    if (!sheet || seen.has(sheet)) return null;
    seen.add(sheet);
    let rules;
    try { rules = sheet.cssRules; } catch { return null; }
    if (sheet.href && sheet.href.endsWith('css/cursors.css') && rules.length) return sheet;
    for (const rule of rules) {
      if (rule.styleSheet) { const found = scan(rule.styleSheet); if (found) return found; }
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
function cursorDecls(styleRule, base) {
  const style = styleRule.style;
  let body = '';
  for (let i = 0; i < style.length; i++) {
    const prop = style[i];
    if (!prop.startsWith('--cursor')) continue;
    body += `${prop}:${absolutize(style.getPropertyValue(prop), base)};`;
  }
  return body ? `${styleRule.selectorText}{${body}}` : '';
}

function apply() {
  if (done) return true;
  const sheet = findCursorsSheet();
  if (!sheet) return false;
  let css = '';
  for (const rule of sheet.cssRules) {
    if (rule.selectorText) {
      css += cursorDecls(rule, sheet.href);
    } else if (rule.media) {
      // prefers-color-scheme: dark variants
      let inner = '';
      for (const sub of rule.cssRules) if (sub.selectorText) inner += cursorDecls(sub, sheet.href);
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
