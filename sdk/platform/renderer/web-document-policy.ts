// Web document routing and sandbox policy shared by the document service and
// renderer hosts. Parsing, asset loading, and presentation belong to each host.
export const WEB_DOCUMENT_SANDBOX = "allow-same-origin allow-forms allow-scripts";
export const WEB_DOCUMENT_CSP = "object-src 'none'; base-uri 'none'";
export const WEB_ASSET_ROOT = "/.yore/";

/** Preserve POST bodies through explicit yore:// links/actions in an HTTP engine. */
export function gatewayWebUrl(href: string, form = false): string {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1]?.toLowerCase();
  if (!scheme || ["http", "https", "javascript", "data", "blob", "about", "file"].includes(scheme))
    return href;
  // Gecko cannot navigate to app schemes. The gateway handles the click and
  // answers 204, leaving the current document and history intact.
  return `${WEB_ASSET_ROOT}${form ? "submit" : "open"}/${encodeURIComponent(href)}`;
}
