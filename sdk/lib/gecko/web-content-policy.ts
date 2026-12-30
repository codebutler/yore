// What a WebView's sandbox means when Gecko shows the page (#1832): pure
// helpers, bun-tested, with no engine or page access.
//
// The DOM realizes a WebView as an iframe; Gecko has no iframe around the
// page, so the same rules are spelled for a top-level page:
// - a document is a `data:` URL carrying a Content-Security-Policy that
//   withholds what the sandbox withholds (scripts, form submission);
// - sandboxed remote URLs are refused because a top-level page cannot have
//   an iframe's origin and navigation restrictions;
// - the embedder reaches into a document (links and forms reported, messages
//   both ways) where the DOM's is heard: every document but one that runs no
//   scripts and has an origin of its own.
// The bridge runs through the engine's evaluate, which a page's CSP does not
// block, so it works in a page whose own scripts cannot run.
import type { WebViewMessage, WebViewSandbox } from "../../platform/renderer/types.ts";

/** The Content-Security-Policy a sandboxed document carries, or null. */
export function contentPolicy(sandbox: WebViewSandbox | undefined): string | null {
  if (!sandbox) return null;
  const directives: string[] = [];
  if (!sandbox.scripts) directives.push("script-src 'none'");
  if (!sandbox.forms) directives.push("form-action 'none'");
  return directives.length ? directives.join("; ") : null;
}

const DOCTYPE = /^[\t\n\f\r ]*<!doctype[^>]*>/i;

/** The document with its sandbox's policy as the first thing it parses (after
 *  a doctype, so the page keeps its rendering mode). */
export function withContentPolicy(html: string, sandbox: WebViewSandbox | undefined): string {
  const policy = contentPolicy(sandbox);
  if (!policy) return html;
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
  const doctype = DOCTYPE.exec(html)?.[0] ?? "";
  return doctype + meta + html.slice(doctype.length);
}

/** A document as an address the engine loads. */
export function documentUrl(html: string, sandbox: WebViewSandbox | undefined): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(withContentPolicy(html, sandbox))}`;
}

/** Whether the embedder hears of a document's links, forms and messages, and
 *  posts to it. In the DOM a document that runs scripts reports them itself,
 *  and one with the desktop's origin is listened to. */
export function bridged(sandbox: WebViewSandbox | undefined): boolean {
  return !sandbox || sandbox.scripts === true || sandbox.sameOrigin === true;
}

/** Whether a submitted form is reported (the DOM's iframe submits only when
 *  unsandboxed or allowed forms). */
export function formsAllowed(sandbox: WebViewSandbox | undefined): boolean {
  return !sandbox || sandbox.forms === true;
}

/** How an address that is not a document is shown: loaded by the engine, read
 *  by the page and shown as a document (the engine cannot reach the desktop's
 *  own blob: and data: addresses), or refused with why. */
export function sourcePlan(
  url: string,
  sandbox: WebViewSandbox | undefined,
):
  | { readonly type: "load" }
  | { readonly type: "read" }
  | { readonly type: "refuse"; readonly why: string } {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase() ?? "";
  if (scheme === "blob" || scheme === "data") return { type: "read" };
  // Gecko loads a remote address as a top-level page. It cannot give that
  // page an iframe's opaque origin, navigation limits, or other sandbox
  // restrictions. Only an unsandboxed address can be loaded directly.
  if (sandbox) return { type: "refuse", why: "A sandboxed remote page can't be shown here." };
  return { type: "load" };
}

/** Installs the page side of the bridge; `forms` reports submissions. Each
 *  load is a new document, so it is installed as every one begins, and in a
 *  document that has it already it does nothing.
 *
 *  A link is followed as in the browser's frame (`reportNavigation` in
 *  web-view-navigation.ts, which the test holds this to; why the page is asked
 *  through its classes is said there). It is refused and told of before the page
 *  can keep it from the app. Only one that leads to a place in the page is the
 *  page's own to answer first, and is scrolled to when the page did not. Under a
 *  `<base>` no link leads there by itself, so each is refused, and one to a place
 *  is scrolled to whatever the page did. */
export function bridgeScript(forms: boolean, report = true): string {
  return `(() => {
  if (Object.hasOwn(window, "__yoreBridge")) return "";
  const queue = (window.__yoreBridge = []);
  window.__yoreHostSends = 0;
  const { Document, Element, HTMLFormElement, Node } = window;
  const said = (on, name) => Element.prototype.getAttribute.call(on, name);
  const links = "a[href], area[href], svg a, math[*|href], math [*|href]";
  const linksOn = (event) =>
    event.composedPath().filter((on) => on instanceof Element && Element.prototype.matches.call(on, links));
  const hrefOf = (link) => said(link, "href") ?? said(link, "xlink:href");
  const leadsWithin = (link) => {
    const href = hrefOf(link);
    if (!href?.startsWith("#")) return false;
    try {
      const to = new URL(href, Reflect.get(Node.prototype, "baseURI", document)).href;
      return to.split("#")[0] === Reflect.get(Document.prototype, "URL", document).split("#")[0];
    } catch {
      return false;
    }
  };
  const goWithin = (fragment) => {
    let name = fragment;
    try { name = decodeURIComponent(fragment); } catch {}
    const { getElementById, getElementsByName } = Document.prototype;
    const place = getElementById.call(document, name) ?? getElementsByName.call(document, name)[0];
    if (place) window.scrollBy(0, Element.prototype.getBoundingClientRect.call(place).top);
    else if (!name || name === "top") window.scrollTo(0, 0);
  };
  let refused = null;
  window.addEventListener("click", (event) => {
    const on = linksOn(event);
    if (!on.length) return;
    if (!on.every(leadsWithin)) {
      event.preventDefault();
      refused = event;
    }
    const href = hrefOf(on[0]);
    if (href && ${String(report)}) queue.push({ type: "link", href });
  }, true);
  window.addEventListener("click", (event) => {
    const link = linksOn(event)[0];
    if (!link) return;
    const isAnswered = event.defaultPrevented && event !== refused;
    event.preventDefault();
    const href = hrefOf(link);
    if (!href?.startsWith("#") || isAnswered) return;
    try { goWithin(href.slice(1)); } catch {}
  });
  ${
    forms
      ? `window.addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    const submitter = event.submitter || null;
    const fields = {};
    for (const [key, value] of new FormData(form, submitter)) fields[key] = typeof value === "string" ? value : "";
    const asked = (name) => (submitter && said(submitter, "form" + name)) || said(form, name) || "";
    const verb = asked("method").toUpperCase() === "POST" ? "POST" : "GET";
    if (${String(report)}) queue.push({ type: "form", verb, fields, action: asked("action") });
  }, true);`
      : ""
  }
  ${
    report
      ? `window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    if (window.__yoreHostSends > 0) { window.__yoreHostSends--; return; }
    queue.push({ type: "message", data: event.data });
  });`
      : ""
  }
  return "";
})()`;
}

/** Has the page report nothing more: another takes its place, which this one
 *  is shown until. Its links stay refused. */
export const HUSH_BRIDGE =
  "if (window.__yoreBridge) { window.__yoreBridge.length = 0; window.__yoreBridge.push = () => 0; } ''";

/** Has it report again: the page that took its place is in the same document, as
 *  one is that differs in what is after the `#`. */
export const HEED_BRIDGE =
  'if (Object.hasOwn(window, "__yoreBridge")) delete window.__yoreBridge.push; ""';

/** Takes what the page queued since the last drain, as JSON text. */
export const DRAIN_BRIDGE =
  'window.__yoreBridge ? JSON.stringify(window.__yoreBridge.splice(0)) : "[]"';

/** One thing the page reported. */
export type BridgeReport =
  | { readonly type: "link"; readonly href: string }
  | {
      readonly type: "form";
      readonly verb: "GET" | "POST";
      readonly fields: Readonly<Record<string, string>>;
      readonly action: string;
    }
  | { readonly type: "message"; readonly data: WebViewMessage };

/** Reads a drain's text; anything malformed is dropped. */
export function parseBridgeReports(text: string): BridgeReport[] {
  let value: unknown;
  try {
    value = JSON.parse(text || "[]");
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const reports: BridgeReport[] = [];
  for (const item of value as unknown[]) {
    if (!item || typeof item !== "object") continue;
    const report = item as Record<string, unknown>;
    if (report.type === "link" && typeof report.href === "string")
      reports.push({ type: "link", href: report.href });
    else if (
      report.type === "form" &&
      (report.verb === "GET" || report.verb === "POST") &&
      typeof report.action === "string" &&
      report.fields &&
      typeof report.fields === "object"
    ) {
      const fields: Record<string, string> = {};
      for (const [key, field] of Object.entries(report.fields as Record<string, unknown>))
        fields[key] = typeof field === "string" ? field : "";
      reports.push({ type: "form", verb: report.verb, fields, action: report.action });
    } else if (report.type === "message")
      reports.push({ type: "message", data: (report.data ?? null) as WebViewMessage });
  }
  return reports;
}

/** The script that posts `message` into the page. Binary data travels as
 *  base64 and arrives as an ArrayBuffer. */
export function postScript(message: WebViewMessage): string {
  const encode = (value: WebViewMessage): unknown => {
    if (value instanceof ArrayBuffer) {
      let binary = "";
      const bytes = new Uint8Array(value);
      for (let i = 0; i < bytes.length; i += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { __yoreBuffer: btoa(binary) };
    }
    if (Array.isArray(value)) return (value as readonly WebViewMessage[]).map(encode);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) out[key] = encode(item);
      return out;
    }
    return value === undefined ? null : value;
  };
  return `(() => {
  const revive = (value) => {
    if (Array.isArray(value)) return value.map(revive);
    if (value && typeof value === "object") {
      if (typeof value.__yoreBuffer === "string") {
        const binary = atob(value.__yoreBuffer);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes.buffer;
      }
      const out = {};
      for (const key of Object.keys(value)) out[key] = revive(value[key]);
      return out;
    }
    return value;
  };
  window.__yoreHostSends = (window.__yoreHostSends || 0) + 1;
  window.postMessage(revive(${JSON.stringify(encode(message))}), "*");
  return "";
})()`;
}
