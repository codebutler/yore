// Browser iframe realization of WebView's semantic desktop-chrome request.
// The web page stays authored HTML; this host adds its own content theme and
// scrollbar artwork before assigning srcdoc.
import type { WebViewSandbox } from "../web-view-contract.ts";
import { SCROLLBAR_CSS } from "./scrollbar-css.ts";
import { NAVIGATION_REPORT, reportNavigation } from "./web-view-navigation.ts";

/**
 * The iframe `sandbox` attribute of every page a WebView shows. A page that
 * may run scripts never has the desktop's origin, whatever was asked for: it
 * would have the desktop's storage and files, and its scripts are the
 * program's or a stranger's. One with no sandbox set runs its scripts and
 * forms in an origin of its own. The desktop's origin is for a page with no
 * scripts, so the desktop can read which link was clicked.
 *
 * There is no permission for windows (`allow-popups`) or for taking the
 * desktop's own page elsewhere (`allow-top-navigation`), and none is to be
 * added: either would let a page out of these rules.
 */
export function sandboxTokens(sandbox: WebViewSandbox | undefined): string {
  if (!sandbox) return "allow-scripts allow-forms";
  const tokens: string[] = [];
  if (sandbox.scripts) tokens.push("allow-scripts");
  else if (sandbox.sameOrigin) tokens.push("allow-same-origin");
  if (sandbox.forms) tokens.push("allow-forms");
  return tokens.join(" ");
}

/** The address a frame may load, or null: a `javascript:` one is a script and
 *  no page. */
export function frameSource(source: string, base: string): string | null {
  try {
    return new URL(source, base).protocol === "javascript:" ? null : source;
  } catch {
    return source;
  }
}

/** A document that runs scripts reports its own links and forms: it has an
 *  origin of its own, so the desktop cannot listen in it. */
export function withNavigationReports(html: string): string {
  const script =
    `<script>(${reportNavigation.toString()})(document, (navigation) =>` +
    `parent.postMessage({ ${JSON.stringify(NAVIGATION_REPORT)}: navigation }, "*"));</script>`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? "";
  return doctype + script + html.slice(doctype.length);
}

const LINKED_THEME =
  '<link rel="stylesheet" href="sdk/platform/renderer/dom/styles/theme-colors.css">';

/** `theme` is the colours' style sheet, for a document that can link to none. */
export function withDesktopWebChrome(html: string, theme?: string): string {
  const colours = theme === undefined ? LINKED_THEME : `<style>${theme}</style>`;
  const inject = `${colours}<style>${SCROLLBAR_CSS}</style>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + inject);
  if (/<html[^>]*>/i.test(html))
    return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${inject}</head>`);
  return `<head>${inject}</head>${html}`;
}
