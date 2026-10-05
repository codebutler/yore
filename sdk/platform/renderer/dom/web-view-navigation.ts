import { connectWebDocumentTheme } from "./web-document.ts";

// Renderer-private form-submit + link-click interception for a page-rendering iframe. Both
// consumers — Surf (serving live peers) and Spin's preview pane (running the
// renderer locally against the editor buffer) — host their rendered page in
// an iframe sandboxed `allow-same-origin allow-forms` (no scripts), and need
// to intercept its <a> clicks and <form> submits to route through their own
// navigator/simulator. Without this, an <a href> goes nowhere (srcdoc has no
// real URL) and a <form method=post> silently fails the same way.
//
// Listeners re-attach on every iframe `load` because each srcdoc swap gives
// us a fresh document; the old listeners go away with the old document.

/**
 * @param {HTMLIFrameElement} iframe
 * @param {{
 *   onPost?: (fields: Record<string, string>, action: string) => void,
 *   onGet?:  (fields: Record<string, string>, action: string) => void,
 *   onLink?: (href: string) => void,
 * }} handlers
 * @returns {() => void} teardown — removes the load listener
 */
export function wireIframeNav(
  iframe: HTMLIFrameElement,
  {
    onPost,
    onGet,
    onLink,
  }: {
    onPost?: (fields: Record<string, string>, action: string) => void;
    onGet?: (fields: Record<string, string>, action: string) => void;
    onLink?: (href: string) => void;
  } = {},
): () => void {
  const stopTheme = connectWebDocumentTheme(iframe);
  function attach() {
    let doc;
    try {
      doc = iframe.contentDocument;
    } catch {
      return;
    }
    if (!doc) return;
    if (onLink) {
      doc.addEventListener("click", (e) => {
        const t = e.target as HTMLElement;
        const a = t && t.closest ? t.closest("a[href]") : null;
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute("href");
        if (href) onLink(href);
      });
    }
    if (onPost || onGet) {
      doc.addEventListener("submit", (e) => {
        const t = e.target as HTMLElement;
        const form: HTMLFormElement | null = t && t.closest ? t.closest("form") : null;
        if (!form) return;
        e.preventDefault();
        /** @type {Record<string, string>} */
        const fields: Record<string, string> = {};
        const submitter = (e as SubmitEvent).submitter as
          | HTMLButtonElement
          | HTMLInputElement
          | null;
        for (const [k, v] of new FormData(form, submitter)) {
          fields[k] = typeof v === "string" ? v : "";
        }
        const method = (
          submitter?.getAttribute("formmethod") ||
          form.getAttribute("method") ||
          "GET"
        ).toUpperCase();
        const action = submitter?.getAttribute("formaction") || form.getAttribute("action") || "";
        if (method === "POST") onPost?.(fields, action);
        else onGet?.(fields, action);
      });
    }
  }
  iframe.addEventListener("load", attach);
  return () => {
    iframe.removeEventListener("load", attach);
    stopTheme();
  };
}
