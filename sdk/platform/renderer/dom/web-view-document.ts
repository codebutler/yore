// Browser iframe realization of WebView's semantic desktop-chrome request.
// The web page stays authored HTML; this host adds its own content theme and
// scrollbar artwork before assigning srcdoc.
import { SCROLLBAR_CSS } from "./scrollbar-css.ts";

export function withDesktopWebChrome(html: string): string {
  const inject =
    '<link rel="stylesheet" href="sdk/platform/renderer/dom/styles/theme-colors.css">' +
    `<style>${SCROLLBAR_CSS}</style>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + inject);
  if (/<html[^>]*>/i.test(html))
    return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${inject}</head>`);
  return `<head>${inject}</head>${html}`;
}
