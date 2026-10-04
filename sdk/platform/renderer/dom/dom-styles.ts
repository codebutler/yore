// Browser stylesheet renderer. This is the only module that lowers semantic
// stylesheet resources into native constructed sheets.

import {
  registeredStyleRules,
  setStyleResourceHost,
  setStyleRuleSink,
  type StyleSheetResource,
} from "./stylesheets.ts";

const nativeSheets = new Map<StyleSheetResource, CSSStyleSheet>();
const insertedRules = new WeakMap<CSSStyleSheet, Set<string>>();

function nativeSheet(resource: StyleSheetResource): CSSStyleSheet {
  let sheet = nativeSheets.get(resource);
  if (!sheet) {
    sheet = new CSSStyleSheet();
    if (resource.cssText !== undefined) sheet.replaceSync(resource.cssText);
    nativeSheets.set(resource, sheet);
    insertedRules.set(sheet, new Set());
  }
  return sheet;
}

function insert(resource: StyleSheetResource, rule: string): void {
  const sheet = nativeSheet(resource);
  const seen = insertedRules.get(sheet);
  if (!seen || seen.has(rule)) return;
  sheet.insertRule(rule, sheet.cssRules.length);
  seen.add(rule);
}

/** Install browser lowering for semantic stylesheet resources. */
export function installDomStyles(): void {
  // DomWidgetRenderer is also imported by structural Bun tests. Keep that
  // import headless-safe even when another test has already registered GUI
  // style rules that the sink would otherwise replay immediately.
  if (typeof CSSStyleSheet === "undefined" || typeof document === "undefined") return;
  setStyleRuleSink({ insert });
  setStyleResourceHost({
    adopt(resources) {
      const next = [...document.adoptedStyleSheets];
      for (const resource of resources) {
        const sheet = nativeSheet(resource);
        if (!next.includes(sheet)) next.push(sheet);
      }
      document.adoptedStyleSheets = next;
    },
  });
}

/** Resolve one semantic stylesheet for a browser-owned shadow root. */
export function resolveStyleSheetResource(resource: StyleSheetResource): CSSStyleSheet {
  const sheet = nativeSheet(resource);
  for (const rule of registeredStyleRules(resource)) insert(resource, rule);
  return sheet;
}
