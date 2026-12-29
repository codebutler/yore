// Bun/native realization of the web service's document chrome. HTMLRewriter
// parses authored markup without a browser DOM; checkout assets come from the
// native host's repository reader.
import {
  gatewayWebUrl,
  WEB_ASSET_ROOT,
  WEB_DOCUMENT_CSP,
} from "../renderer/web-document-policy.ts";
import type { WebDocumentHost } from "../web-document-host.ts";

type AssetReader = (path: string) => Promise<Uint8Array>;

// Bun supplies HTMLRewriter at runtime; the repository's DOM-free TypeScript
// program intentionally has no browser HTML parser declarations.
interface NativeHtmlElement {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  prepend(content: string, options?: { html?: boolean }): void;
  setInnerContent(content: string): void;
  onEndTag(handler: () => void): void;
}

interface NativeHtmlHandler {
  element?(element: NativeHtmlElement): void;
  text?(chunk: { text: string }): void;
}

interface NativeHtmlRewriter {
  on(selector: string, handler: NativeHtmlHandler): NativeHtmlRewriter;
  transform(response: Response): Response;
}

declare const HTMLRewriter: { new (): NativeHtmlRewriter };

function escaped(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

async function documentShape(html: string) {
  let hasHtml = false;
  let hasHead = false;
  let hasTitle = false;
  let hasFontLink = false;
  let title = "";
  let heading = "";
  let readingTitle = false;
  let readingHeading = false;
  let sawHeading = false;
  const scan = new HTMLRewriter()
    .on("html", {
      element() {
        hasHtml = true;
      },
    })
    .on("head", {
      element() {
        hasHead = true;
      },
    })
    .on("title", {
      element(element) {
        if (hasTitle) return;
        hasTitle = true;
        readingTitle = true;
        element.onEndTag(() => {
          readingTitle = false;
        });
      },
      text(chunk) {
        if (readingTitle) title += chunk.text;
      },
    })
    .on("h1", {
      element(element) {
        if (sawHeading) return;
        sawHeading = true;
        readingHeading = true;
        element.onEndTag(() => {
          readingHeading = false;
        });
      },
      text(chunk) {
        if (readingHeading) heading += chunk.text;
      },
    })
    .on("link[data-yore-fonts]", {
      element() {
        hasFontLink = true;
      },
    });
  await scan.transform(new Response(html)).text();
  return { hasHtml, hasHead, hasTitle, hasFontLink, title, heading };
}

function documentSource(html: string, hasHtml: boolean): string {
  return hasHtml ? html : `<html><body>${html}</body></html>`;
}

async function rewriteLinks(html: string): Promise<string> {
  const shape = await documentShape(html);
  const source = documentSource(html, shape.hasHtml);
  const rewrite = new HTMLRewriter()
    .on("a[href], area[href]", {
      element(element) {
        element.setAttribute("href", gatewayWebUrl(element.getAttribute("href") ?? ""));
      },
    })
    .on("form[action]", {
      element(element) {
        element.setAttribute("action", gatewayWebUrl(element.getAttribute("action") ?? "", true));
      },
    })
    .on("button[formaction], input[formaction]", {
      element(element) {
        element.setAttribute(
          "formaction",
          gatewayWebUrl(element.getAttribute("formaction") ?? "", true),
        );
      },
    });
  const output = await rewrite.transform(new Response(source)).text();
  return /^\s*<!doctype\b/i.test(output) ? output : `<!doctype html>\n${output}`;
}

async function decorated(html: string): Promise<string> {
  const shape = await documentShape(html);
  const source = documentSource(html, shape.hasHtml);
  const fallbackTitle = shape.heading.trim() || "YoreNet";
  const chrome =
    `<meta http-equiv="Content-Security-Policy" content="${escaped(WEB_DOCUMENT_CSP)}">` +
    '<meta name="yore-document" content="2">' +
    (shape.hasFontLink
      ? ""
      : `<link rel="stylesheet" data-yore-fonts href="${WEB_ASSET_ROOT}fonts.css">`) +
    (shape.hasTitle ? "" : `<title>${escaped(fallbackTitle)}</title>`);
  const decorate = new HTMLRewriter()
    .on(shape.hasHead ? "head" : "html", {
      element(element) {
        element.prepend(shape.hasHead ? chrome : `<head>${chrome}</head>`, { html: true });
      },
    })
    .on("title", {
      element(element) {
        if (!shape.title.trim()) element.setInnerContent(fallbackTitle);
      },
    })
    .on("link[data-yore-fonts]", {
      element(element) {
        element.setAttribute("href", `${WEB_ASSET_ROOT}fonts.css`);
      },
    });
  const output = await decorate.transform(new Response(source)).text();
  return /^\s*<!doctype\b/i.test(output) ? output : `<!doctype html>\n${output}`;
}

export function createNativeWebDocumentHost(
  read: AssetReader,
  /** The engine follows yore:// links itself: they stay as the page has them. */
  { ownLinks = false }: { readonly ownLinks?: boolean } = {},
): WebDocumentHost {
  return {
    prepare: ownLinks ? decorated : async (html) => rewriteLinks(await decorated(html)),
    rewriteLinks: ownLinks ? (html) => html : rewriteLinks,
    async serveAsset(path, method) {
      if (method !== "GET" && method !== "HEAD") return { status: 405, body: "Method Not Allowed" };
      const font = /^\/\.yore\/fonts\/([a-zA-Z0-9_-]+\.(woff2|ttf))$/.exec(path);
      let file: string;
      let mime: string;
      if (path === `${WEB_ASSET_ROOT}fonts.css`) {
        file = "sdk/platform/renderer/dom/styles/fonts.css";
        mime = "text/css; charset=utf-8";
      } else if (font) {
        file = `fonts/${String(font[1])}`;
        mime = font[2] === "woff2" ? "font/woff2" : "font/ttf";
      } else return { status: 404, body: "Not Found" };
      try {
        const bytes = await read(file);
        const body = path.endsWith(".css")
          ? new TextDecoder()
              .decode(bytes)
              .replaceAll("../../../../../fonts/", `${WEB_ASSET_ROOT}fonts/`)
          : bytes;
        return {
          status: 200,
          headers: { "content-type": mime },
          body: method === "HEAD" ? "" : body,
        };
      } catch {
        return { status: 404, body: "Not Found" };
      }
    },
  };
}
