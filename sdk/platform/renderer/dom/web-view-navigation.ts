// Renderer-private link/form interception for WebView previews, such as Spin.
// The srcdoc document has no navigable URL, so its owner handles navigation.

/** A link followed or a form submitted in a page. */
export type PageNavigation =
  | { readonly type: "link"; readonly href: string }
  | {
      readonly type: "form";
      readonly verb: "GET" | "POST";
      readonly fields: Readonly<Record<string, string>>;
      readonly action: string;
    };

/** The property a page with an origin of its own reports a navigation under. */
export const NAVIGATION_REPORT = "yore:web-view-navigation";

/** Reports the links and forms of the page `view` shows instead of letting them
 *  navigate. Its source text also runs inside a page (withNavigationReports), so
 *  it uses nothing from this module.
 *
 *  A name in the page's markup stands before what a document or a form has by
 *  that name (`<img name="getElementById">`), so those are asked through their
 *  classes: the page's own, which is of its own realm. */
export function reportNavigation(
  view: Window & typeof globalThis,
  report: (navigation: PageNavigation) => void,
): void {
  const doc = view.document;
  const said = (on: Element, name: string) => view.Element.prototype.getAttribute.call(on, name);
  /** A place in the page itself, which is scrolled here: from a frame,
   *  `scrollIntoView` would move the desktop as well. */
  const goWithin = (fragment: string) => {
    let name = fragment;
    try {
      name = decodeURIComponent(fragment);
    } catch {
      // It is meant as it is written.
    }
    const page = view.Document.prototype;
    const place = page.getElementById.call(doc, name) ?? page.getElementsByName.call(doc, name)[0];
    if (place) view.scrollBy(0, view.Element.prototype.getBoundingClientRect.call(place).top);
    else if (!name || name === "top") view.scrollTo(0, 0);
  };
  const follow = (event: MouseEvent) => {
    // The window outlasts its first, empty document.
    if (view.document !== doc) return;
    // An `a` in a drawing may lead somewhere with no `href` to be seen, and in
    // a formula anything can be a link.
    const links = "a[href], area[href], svg a, math[*|href], math [*|href]";
    // By the way the click went: `target` is the host of a shadow root, not
    // the link in it.
    const isLink = (on: EventTarget): on is Element =>
      on instanceof view.Element && view.Element.prototype.matches.call(on, links);
    const link = event.composedPath().find(isLink);
    if (!link) return;
    // The page did something of its own with it.
    const isPrevented = event.defaultPrevented;
    event.preventDefault();
    const href = said(link, "href") ?? said(link, "xlink:href");
    if (href?.startsWith("#") && !isPrevented)
      try {
        goWithin(href.slice(1));
      } catch {
        // The page changed what scrolls it: it stays where it is.
      }
    if (href) report({ type: "link", href });
  };
  // At the window, so that what the page does at its document comes first.
  view.addEventListener("click", follow);
  // A middle click would open the link in a browser window of its own.
  view.addEventListener("auxclick", (event) => {
    if (event.button === 1) follow(event);
  });
  view.addEventListener("submit", (event) => {
    const form = event.target;
    if (view.document !== doc || !(form instanceof view.HTMLFormElement)) return;
    event.preventDefault();
    const submitter = event.submitter;
    const fields: Record<string, string> = {};
    for (const [name, value] of new FormData(form, submitter))
      fields[name] = typeof value === "string" ? value : "";
    const asked = (name: string) =>
      (submitter && said(submitter, `form${name}`)) || said(form, name);
    report({
      type: "form",
      verb: asked("method")?.toUpperCase() === "POST" ? "POST" : "GET",
      fields,
      action: asked("action") || "",
    });
  });
}

/** Whether a message from a page is a navigation it reports, and which. */
export function reportedNavigation(data: unknown): PageNavigation | null {
  if (typeof data !== "object" || data === null || !(NAVIGATION_REPORT in data)) return null;
  const said = data[NAVIGATION_REPORT] as Partial<Record<string, unknown>> | null;
  if (typeof said !== "object" || said === null) return null;
  if (said.type === "link" && typeof said.href === "string")
    return { type: "link", href: said.href };
  const { verb, fields, action } = said;
  if (
    said.type !== "form" ||
    (verb !== "GET" && verb !== "POST") ||
    typeof action !== "string" ||
    typeof fields !== "object" ||
    fields === null
  )
    return null;
  const values = Object.entries(fields).filter(
    (field): field is [string, string] => typeof field[1] === "string",
  );
  return { type: "form", verb, fields: Object.fromEntries(values), action };
}

/** Listens in the frame's page after each load, where the desktop can reach
 *  into it (a page with no scripts); each load is a fresh document. Returns
 *  the teardown. */
export function wireIframeNav(
  iframe: HTMLIFrameElement,
  report: (navigation: PageNavigation) => void,
): () => void {
  const attach = () => {
    const view = iframe.contentWindow as (Window & typeof globalThis) | null;
    if (view && iframe.contentDocument) reportNavigation(view, report);
  };
  iframe.addEventListener("load", attach);
  return () => {
    iframe.removeEventListener("load", attach);
  };
}
