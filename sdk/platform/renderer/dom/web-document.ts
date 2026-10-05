import { WEB_DOCUMENT_CSP, WEB_ASSET_ROOT, gatewayWebUrl } from "../../../system/web/document.ts";
import { themeAccent } from "../../theme-palette.ts";
import { onAccentChange } from "./theme-observations.ts";
import { webControlCss } from "./web-theme.ts";

const fonts = new URL("./styles/fonts.css", import.meta.url).href;

/** Transport adaptation only: the publisher already compiled the document. */
export function prepareWebDocument(html: string, gateway = false): string {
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
  fontLink.href = gateway ? `${WEB_ASSET_ROOT}fonts.css` : fonts;
  // No page scripts run, so navigable URLs are stable after parsing. Native
  // HTTP redirects handle explicit Yore links and preserve POST bodies.
  if (gateway) {
    for (const [selector, attr] of [
      ["a[href],area[href]", "href"],
      ["form[action]", "action"],
      ["button[formaction],input[formaction]", "formaction"],
    ]) {
      for (const el of doc.querySelectorAll(selector!)) {
        el.setAttribute(attr!, gatewayWebUrl(el.getAttribute(attr!) || "", attr !== "href"));
      }
    }
  }
  return "<!doctype html>\n" + doc.documentElement.outerHTML;
}

/** Follow the reader's palette without reloading the iframe or changing its DOM state. */
export function connectWebDocumentTheme(iframe: HTMLIFrameElement): () => void {
  const media = matchMedia("(prefers-color-scheme: dark)");
  let sheet: HTMLStyleElement | null = null;
  function update() {
    if (!sheet?.isConnected) return;
    const css = webControlCss(
      media.matches ? "dark" : "light",
      themeAccent(document.documentElement.getAttribute("data-accent")),
      "",
    );
    // Gecko installs these at UA origin. A named layer gives the iframe the
    // same author-over-default precedence without touching page declarations.
    sheet.textContent = `@layer yore-defaults { ${css.replace(/@namespace[^;]+;/, "")} }`;
  }
  function attach() {
    sheet = null;
    let doc: Document | null;
    try {
      doc = iframe.contentDocument;
    } catch {
      return;
    }
    if (!doc?.querySelector('meta[name="yore-document"]')) return;
    sheet = doc.createElement("style");
    doc.head.prepend(sheet);
    update();
  }
  iframe.addEventListener("load", attach);
  const stopAccent = onAccentChange(update);
  media.addEventListener("change", update);
  return () => {
    iframe.removeEventListener("load", attach);
    media.removeEventListener("change", update);
    stopAccent();
    sheet = null;
  };
}
