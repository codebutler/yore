// Browser stylesheet realization for absolute custom-cursor URLs.

let done = false;

function absolutize(value: string, base: string | URL): string {
  return value.replace(
    /url\(\s*(['"]?)([^'")]+)\1\s*\)/g,
    (match: string, quote: string, reference: string) => {
      const target = reference.trim();
      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/|#)/i.test(target)) return match;
      try {
        return `url(${quote}${new URL(target, base).href}${quote})`;
      } catch {
        return match;
      }
    },
  );
}

function findCursorsSheet(): CSSStyleSheet | null {
  const seen = new Set<CSSStyleSheet>();
  const scan = (sheet: CSSStyleSheet | null): CSSStyleSheet | null => {
    if (!sheet || seen.has(sheet)) return null;
    seen.add(sheet);
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      return null;
    }
    if (sheet.href?.endsWith("sdk/platform/renderer/dom/styles/cursors.css") && rules.length)
      return sheet;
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

function cursorDeclarations(styleRule: CSSStyleRule, base: string): string {
  const style = styleRule.style;
  let body = "";
  for (let index = 0; index < style.length; index++) {
    const property = style[index]!;
    if (!property.startsWith("--cursor")) continue;
    body += `${property}:${absolutize(style.getPropertyValue(property), base)};`;
  }
  return body ? `${styleRule.selectorText}{${body}}` : "";
}

function apply(): boolean {
  if (done) return true;
  const sheet = findCursorsSheet();
  if (!sheet?.href) return false;
  const base = sheet.href;
  let css = "";
  for (const rule of sheet.cssRules) {
    if (rule instanceof CSSStyleRule) {
      css += cursorDeclarations(rule, base);
    } else if (rule instanceof CSSMediaRule) {
      let inner = "";
      for (const subrule of rule.cssRules) {
        if (subrule instanceof CSSStyleRule) inner += cursorDeclarations(subrule, base);
      }
      if (inner) css += `@media ${rule.media.mediaText}{${inner}}`;
    }
  }
  done = true;
  if (!css) return true;
  const override = new CSSStyleSheet();
  override.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, override];
  return true;
}

/** Resolve cursor resources once the linked stylesheet has finished parsing. */
export function installCursorPaths(): void {
  if (apply()) return;
  let tries = 0;
  const tick = (): void => {
    if (apply() || ++tries > 120) return;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
