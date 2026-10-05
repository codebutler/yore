// The published representation of a site. Wren runs on the publisher BEFORE
// this conversion; readers never execute it or reinterpret HTML as Markdown.
export { renderWebDocument } from "../../platform/renderer/dom/web-document-source.ts";

export const WEB_DOCUMENT_SANDBOX = "allow-same-origin allow-forms";
export const WEB_DOCUMENT_CSP = "script-src 'none'; object-src 'none'; base-uri 'none'";
export const WEB_ASSET_ROOT = "/.yore/";

/** Display-side resolution shared by links and form actions. */
export function resolveWebUrl(href: string, base: string): string {
  try {
    return new URL(href || base, base).href;
  } catch {
    return href;
  }
}

/** Preserve POST bodies through explicit yore:// links/actions in an HTTP engine. */
export function gatewayWebUrl(href: string, form = false): string {
  return /^yore:\/\//i.test(href)
    ? `${WEB_ASSET_ROOT}${form ? "submit" : "open"}/${encodeURIComponent(href)}`
    : href;
}
