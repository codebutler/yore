import { WEB_DOCUMENT_CSP, WEB_ASSET_ROOT, gatewayWebUrl } from "./web-document-policy.ts";
/** Transport adaptation only: the publisher already compiled the document. */
export function prepareWebDocument(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = WEB_DOCUMENT_CSP;
  doc.head.prepend(policy);
  const marker = doc.createElement("meta");
  marker.name = "yore-document";
  marker.content = "2";
  doc.head.append(marker);
  if (!doc.title.trim()) doc.title = doc.querySelector("h1")?.textContent?.trim() || "YoreNet";
  let fontLink = doc.querySelector<HTMLLinkElement>("link[data-yore-fonts]");
  if (!fontLink) {
    fontLink = doc.createElement("link");
    fontLink.rel = "stylesheet";
    fontLink.setAttribute("data-yore-fonts", "");
    doc.head.prepend(fontLink);
  }
  fontLink.href = `${WEB_ASSET_ROOT}fonts.css`;
  // Rewrite authored links and form actions before page scripts run. Native
  // HTTP redirects handle explicit Yore links and preserve POST bodies.
  for (const [selector, attr] of [
    ["a[href],area[href]", "href"],
    ["form[action]", "action"],
    ["button[formaction],input[formaction]", "formaction"],
  ]) {
    for (const el of doc.querySelectorAll(selector!)) {
      el.setAttribute(attr!, gatewayWebUrl(el.getAttribute(attr!) || "", attr !== "href"));
    }
  }
  return "<!doctype html>\n" + doc.documentElement.outerHTML;
}
