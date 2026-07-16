// help/frame-links.js — DOM-side link wiring for the Help article iframe.
// The toolkit view hands the iframe element over as an opaque hostEl handle;
// this module (plain .js — outside the no-DOM gate) owns the contentDocument
// access. help:// links route back into the tree; http(s) links open in the
// browser. The iframe is sandboxed without allow-scripts, so we read its DOM
// (allow-same-origin) and delegate clicks. Setting the iframe's own content
// (src/srcdoc/sandbox) is the toolkit's ContentFrame widget (see view.ts).

/**
 * @param {any} frameEl  the <iframe> (opaque handle from the view)
 * @param {{ onHelpLink: (value: string) => void,
 *           onExternalLink: (href: string) => void }} handlers
 */
export function wireFrameLinks(
  frameEl: unknown,
  handlers: {
    onHelpLink: (value: string) => void;
    onExternalLink: (href: string) => void;
  },
) {
  const frame = frameEl as HTMLIFrameElement;
  frame.addEventListener("load", () => {
    const doc = frame.contentDocument;
    if (!doc) return;
    doc.addEventListener("click", (e) => {
      const a = (e.target as HTMLElement)?.closest?.("a");
      if (!a) return;
      const href = a.getAttribute("href") || "";
      if (href.startsWith("help://")) {
        e.preventDefault();
        handlers.onHelpLink(href.slice("help://".length));
      } else if (/^https?:\/\//.test(href)) {
        e.preventDefault();
        handlers.onExternalLink(href);
      }
    });
  });
}
