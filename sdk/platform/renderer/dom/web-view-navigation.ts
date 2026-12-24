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

/** Reports `doc`'s links and forms instead of letting them navigate. Its
 *  source text also runs inside a page (withNavigationReports), so it uses
 *  nothing from this module. */
export function reportNavigation(
  doc: Document,
  report: (navigation: PageNavigation) => void,
): void {
  // The page's elements are of its own realm: `instanceof Element` is false.
  const closest = (target: EventTarget | null, selector: string) =>
    target && "closest" in target ? (target as Element).closest(selector) : null;
  /** A place in the page itself, which is scrolled here: from a frame,
   *  `scrollIntoView` would move the desktop as well. */
  const goWithin = (fragment: string) => {
    let name = fragment;
    try {
      name = decodeURIComponent(fragment);
    } catch {
      // It is meant as it is written.
    }
    const view = doc.defaultView;
    const place = doc.getElementById(name) ?? doc.getElementsByName(name)[0];
    if (place) view?.scrollBy(0, place.getBoundingClientRect().top);
    else if (!name || name === "top") view?.scrollTo(0, 0);
  };
  const follow = (event: MouseEvent) => {
    // An `a` in a drawing may lead somewhere with no `href` to be seen, and in
    // a formula anything can be a link.
    const links = "a[href], area[href], svg a, math[*|href], math [*|href]";
    // By the way the click went: `target` is the host of a shadow root, not
    // the link in it.
    const isLink = (on: EventTarget): on is Element =>
      // The way ends at the window, where a name of the page's own may answer.
      typeof (on as Partial<Element>).matches === "function" && (on as Element).matches(links);
    const link = event.composedPath().find(isLink);
    if (!link) return;
    // The page did something of its own with it.
    const isPrevented = event.defaultPrevented;
    event.preventDefault();
    const href = link.getAttribute("href") ?? link.getAttribute("xlink:href");
    if (href?.startsWith("#") && !isPrevented) goWithin(href.slice(1));
    if (href) report({ type: "link", href });
  };
  doc.addEventListener("click", follow);
  // A middle click would open the link in a browser window of its own.
  doc.addEventListener("auxclick", (event) => {
    if (event.button === 1) follow(event);
  });
  doc.addEventListener("submit", (event) => {
    const form = closest(event.target, "form") as HTMLFormElement | null;
    if (!form) return;
    event.preventDefault();
    const submitter = event.submitter;
    const fields: Record<string, string> = {};
    for (const [name, value] of new FormData(form, submitter))
      fields[name] = typeof value === "string" ? value : "";
    const said = (name: string) =>
      submitter?.getAttribute(`form${name}`) || form.getAttribute(name);
    report({
      type: "form",
      verb: said("method")?.toUpperCase() === "POST" ? "POST" : "GET",
      fields,
      action: said("action") || "",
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
    const doc = iframe.contentDocument;
    if (doc) reportNavigation(doc, report);
  };
  iframe.addEventListener("load", attach);
  return () => {
    iframe.removeEventListener("load", attach);
  };
}
