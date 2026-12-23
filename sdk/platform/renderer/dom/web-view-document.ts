// Browser iframe realization of WebView's semantic desktop-chrome request.
// The web page stays authored HTML; this host adds its own content theme and
// scrollbar artwork before assigning srcdoc.
import { SCROLLBAR_CSS } from "./scrollbar-css.ts";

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
