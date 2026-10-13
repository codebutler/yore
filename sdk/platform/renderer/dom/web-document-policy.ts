export const WEB_DOCUMENT_SANDBOX = "allow-same-origin allow-forms allow-scripts";
export const WEB_DOCUMENT_CSP = "object-src 'none'; base-uri 'none'";
export const WEB_ASSET_ROOT = "/.yore/";

/** Preserve POST bodies through explicit yore:// links/actions in an HTTP engine. */
export function gatewayWebUrl(href: string, form = false): string {
  return /^yore:\/\//i.test(href)
    ? `${WEB_ASSET_ROOT}${form ? "submit" : "open"}/${encodeURIComponent(href)}`
    : href;
}
