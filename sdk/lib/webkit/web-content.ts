// A WebView's page shown by the web engine: an address, or a document given as
// text, with what its sandbox allows. The rules are those of the browser's
// iframe (web-content-policy.ts has them in words); here WebKit keeps them:
// the sandbox is a policy on whatever the page loads, its scripts are off in
// the engine where they are not allowed, and nothing it keeps outlives it.
// The app's side of a page it reaches into runs in a world of its own.
import type {
  WebContentEvents,
  WebContentPage,
  WebContentSession,
} from "../../gui/internal/engine-sessions.ts";
import type { Canvas, Window } from "../../gui/toolkit.ts";
import { beginsHeld, HELD_POLICY } from "../../gui/internal/web-page.ts";
import type { WebPage, WebPageEvent } from "../../platform/native/linux/webkit/engine.ts";
import type { WebViewSandbox } from "../../platform/renderer/types.ts";
import {
  bridgeScript,
  bridged,
  formsAllowed,
  parseBridgeReports,
  postScript,
} from "../gecko/web-content-policy.ts";
import { engineAddressByKey } from "./addresses.ts";
import { pageCanvas, pageSize, pasteInto, type WebHost } from "./page-canvas.ts";

/** Where a document of the app's own origin is; nothing is there. */
const OWN_ORIGIN = "https://document.invalid/";

/** How a sandbox is kept: the policy on what the page loads, and whether the
 *  engine runs its scripts at all. */
export function sandboxPolicy(sandbox: WebViewSandbox | undefined): {
  readonly policy: string;
  readonly noScripts: boolean;
} {
  if (!sandbox) return { policy: "", noScripts: false };
  const noScripts = !sandbox.scripts;
  // A sandboxed document runs no scripts at all, the app's own included, so a
  // page the app reaches into has its scripts turned off by name.
  if (noScripts && bridged(sandbox))
    return {
      policy: ["script-src 'none'", ...(sandbox.forms ? [] : ["form-action 'none'"])].join("; "),
      noScripts,
    };
  const allowed = [
    ...(sandbox.scripts ? ["allow-scripts"] : []),
    ...(sandbox.sameOrigin ? ["allow-same-origin"] : []),
    ...(sandbox.forms ? ["allow-forms"] : []),
  ];
  return { policy: ["sandbox", ...allowed].join(" "), noScripts };
}

/** The policy on a page with this sandbox. `held`: it loads nothing from the web
 *  (web-page.ts). WebKit looks at no policy of a page's own, in its text or
 *  sent with it, once it is given one for the page, so all go in the one it is
 *  given: each after a comma, and each has to allow a thing. */
export function pagePolicy(sandbox: WebViewSandbox | undefined, held: boolean): string {
  return [sandboxPolicy(sandbox).policy, held ? HELD_POLICY : ""].filter(Boolean).join(", ");
}

/** The app's side of a page: what it reports goes to the app as it happens. */
export function contentBridge(sandbox: WebViewSandbox | undefined): string {
  return `${bridgeScript(formsAllowed(sandbox))};
window.__yoreBridge.push = (report) => {
  webkit.messageHandlers.yore.postMessage(JSON.stringify([report]));
};`;
}

export interface WebContentLaunch {
  readonly signal: AbortSignal;
  owner(this: void): Window | null;
  /** `html` in the desktop's colours, with its scrollbars. */
  chrome(this: void, html: string): string;
}

type Shown =
  | { readonly html: string; readonly held: boolean }
  | { readonly address: string }
  | { readonly refused: string };

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** What to give the engine for `page`. An address of this process (blob:,
 *  data:) is read here, since the engine's processes cannot. */
async function resolve(page: WebContentPage, chrome: (html: string) => string): Promise<Shown> {
  if ("document" in page)
    return {
      html: page.desktopChrome ? chrome(page.document) : page.document,
      held: beginsHeld(page.document),
    };
  if (!/^(blob|data):/i.test(page.url)) return { address: engineAddressByKey(page.url) };
  const response = await fetch(page.url);
  const type = response.headers.get("content-type") ?? "";
  if (!/^text\/(html|plain)/i.test(type) && !/^data:text\//i.test(page.url))
    return { refused: `Can't show ${type || "this content"} here.` };
  const body = await response.text();
  return {
    html: /^text\/plain/i.test(type) ? `<pre>${escaped(body)}</pre>` : body,
    held: beginsHeld(body),
  };
}

export async function startWebContent(
  host: WebHost,
  canvas: Canvas,
  first: WebContentPage,
  events: WebContentEvents,
  { signal, owner, chrome }: WebContentLaunch,
): Promise<WebContentSession> {
  const engine = await host.engine();
  signal.throwIfAborted();
  let current = first;
  let turn = 0;
  const place = pageCanvas(host, canvas, owner);
  /** The page on it, and what it was opened with: its policy is as it was made,
   *  so another sandbox is another page, and so is one no longer held. */
  let on: { readonly key: string; readonly page: WebPage } | null = null;

  function heard(mine: WebContentPage["sandbox"], event: WebPageEvent): void {
    switch (event.type) {
      case "picture":
        events.overlay(null);
        return;
      case "load":
        if (event.phase === "finished") events.loaded();
        return;
      case "failed":
        events.overlay(`This page did not load: ${event.why}`);
        return;
      case "gone":
        events.overlay(`This page stopped: ${event.why}.`);
        return;
      case "new-window":
      case "outside":
        // The app decides, as for a link.
        if (bridged(mine)) events.link(event.address);
        return;
      case "message":
        for (const report of parseBridgeReports(event.text)) {
          if (report.type === "link") events.link(report.href);
          else if (report.type === "form") events.form(report.verb, report.fields, report.action);
          else events.message(report.data);
        }
        return;
      case "context-menu":
        openMenu(event);
        return;
      default:
    }
  }

  function openMenu(event: Extract<WebPageEvent, { type: "context-menu" }>): void {
    void Promise.all([
      import("../../gui/toolkit.ts"),
      import("../../gui/menu.ts"),
      import("../../gui/environment.ts"),
    ]).then(([{ Menu }, { openContextMenu }, { environmentOf }]) => {
      const page = on?.page;
      if (!page || signal.aborted) return;
      const { left, top } = canvas.measure();
      const item = (label: string, enabled: boolean, run: () => void) =>
        new Menu(label).enabled(enabled).onClick(run);
      openContextMenu(
        left + event.x,
        top + event.y,
        new Menu().replaceItems([
          ...(event.editable
            ? [
                item("Cut", event.selection !== "", () => {
                  page.edit("Cut");
                }),
              ]
            : []),
          item("Copy", event.selection !== "", () => {
            page.edit("Copy");
          }),
          ...(event.editable
            ? [
                item("Paste", true, () => {
                  void pasteInto(page);
                }),
              ]
            : []),
          item("Select All", true, () => {
            page.edit("SelectAll");
          }),
        ]),
        environmentOf(canvas),
      );
    });
  }

  /** The page for `sandbox`, on the canvas. One that is `held` has no way to
   *  another computer either, whatever its engine makes of the policy. */
  function pageFor(sandbox: WebViewSandbox | undefined, held: boolean) {
    const { noScripts } = sandboxPolicy(sandbox);
    const policy = pagePolicy(sandbox, held);
    const bridge = bridged(sandbox) ? contentBridge(sandbox) : "";
    const key = `${String(held)} ${String(noScripts)} ${policy} ${bridge}`;
    if (on?.key === key) return on.page;
    const page = engine.open({
      ...pageSize(canvas),
      private: true,
      content: true,
      noScripts,
      offline: held,
      policy,
      bridge,
    });
    on = { key, page };
    place.open(page, {
      // A question of a page sandboxed is not asked, as in the browser.
      asks: sandbox === undefined,
      heard: (event) => {
        heard(sandbox, event);
      },
    });
    return page;
  }

  async function show(page: WebContentPage): Promise<void> {
    host.opened();
    current = page;
    const mine = ++turn;
    const what = await resolve(page, chrome);
    if (mine !== turn || signal.aborted) return;
    if ("refused" in what) {
      events.overlay(what.refused);
      return;
    }
    const shown = pageFor(page.sandbox, "html" in what && what.held);
    if ("address" in what) shown.load(what.address);
    else shown.html(what.html, bridged(page.sandbox) ? OWN_ORIGIN : "");
  }

  await show(first);
  return {
    show(page) {
      show(page).catch((error: unknown) => {
        events.overlay(`Error: ${error instanceof Error ? error.message : String(error)}`);
      });
    },
    postMessage(message) {
      // As the browser, which posts only to a page of the same origin.
      if (!bridged(current.sandbox)) return;
      on?.page.evaluate(postScript(message), true).catch((error: unknown) => {
        console.error("[webkit] a message was not posted:", error);
      });
    },
    park(value) {
      place.show(!value);
    },
    dispose() {
      turn++;
      place.dispose();
      on = null;
      return Promise.resolve();
    },
  };
}
