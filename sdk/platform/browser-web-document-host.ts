// Browser realization of the web service's document and asset capabilities.
import { prepareWebDocument, rewriteWebDocumentHtml } from "./renderer/dom/web-document.ts";
import { serveWebAsset } from "./renderer/dom/web-assets.ts";
import type { WebDocumentHost } from "./web-document-host.ts";

export const browserWebDocumentHost: WebDocumentHost = {
  prepare: prepareWebDocument,
  rewriteLinks: rewriteWebDocumentHtml,
  serveAsset: serveWebAsset,
};
