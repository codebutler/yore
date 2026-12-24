// A browser's page shown by the web engine: what an EngineSurface starts
// (Surf's tabs). It goes where it is sent, back and forward in the page's own
// history, and reports where it is as the Gecko session does.
import type { EngineSession, EngineSessionEvents } from "../../gui/internal/engine-sessions.ts";
import {
  Box,
  foregroundColor,
  Text,
  windowColor,
  type Canvas,
  type EngineSurfaceLoad,
  type Window,
} from "../../gui/toolkit.ts";
import { present } from "../../gui/internal/present.ts";
import { environmentOf } from "../../gui/environment.ts";
import type { WebPage, WebPageEvent } from "../../platform/native/linux/webkit/engine.ts";
import { showContextMenuAt } from "../gecko/chrome.ts";
import { engineAddress, leadsToFiles, placeOf, shownAddress } from "./addresses.ts";
import { failurePage, RELOAD } from "./failure-page.ts";
import { pageSize, pasteInto, pageCanvas, type WebHost } from "./page-canvas.ts";

/** How long a page that fills the screen says whose it is. */
const WHOSE_MS = 5000;
/** How long a page another opened waits for somebody to show it. */
const UNCLAIMED_MS = 30_000;

export interface WebSessionLaunch {
  readonly signal: AbortSignal;
  readonly events: EngineSessionEvents;
  owner(this: void): Window | null;
}

type Change = "same" | "redirect" | "navigate" | "seed";

/** Tells how a page came to each address, from how many pages are behind it:
 *  one more is a new page, as many are the same entry with another address. */
export function locationChanges(): {
  /** The app sent it somewhere. */
  sent(): void;
  classify(address: string, behind: number): Change;
} {
  let sent = true;
  let last: { address: string; behind: number } | null = null;
  return {
    sent() {
      sent = true;
    },
    classify(address, behind) {
      const before = last;
      last = { address, behind };
      if (sent) {
        sent = false;
        return before ? "redirect" : "seed";
      }
      if (before?.address === address && before.behind === behind) return "same";
      return before?.behind === behind ? "redirect" : "navigate";
    },
  };
}

/** The address a page gives another program, as that program gets it, and its
 *  scheme. Null for one that is no address, or that wraps another
 *  (`#link=`): what the user is asked about is what opens. */
export function outsideAddress(
  asked: string,
): { readonly scheme: string; readonly address: string } | null {
  let at: URL;
  try {
    at = new URL(asked);
  } catch {
    return null;
  }
  return /#link=/i.test(at.href) ? null : { scheme: at.protocol.slice(0, -1), address: at.href };
}

export async function startWebSession(
  host: WebHost,
  canvas: Canvas,
  load: EngineSurfaceLoad,
  { signal, events, owner }: WebSessionLaunch,
): Promise<EngineSession> {
  const engine = await host.engine();
  signal.throwIfAborted();
  const changes = locationChanges();
  const taken = load.opened ? engine.adopt(load.opened) : null;
  const page: WebPage = taken ?? engine.open(pageSize(canvas));
  let title = "";
  let uncovered = false;
  const uncover = () => {
    if (uncovered) return;
    uncovered = true;
    events.overlay(null);
  };
  /** The page's latest address and what it can do, for its menu. */
  let here = { address: "", back: false, forward: false, local: false };

  let leaveFullScreen: (() => void) | null = null;
  const isShown = () => !signal.aborted && canvas.lifecycle === "mounted" && !!canvas.parent;
  /** Tells the page that it does not fill the screen. */
  function leavePageFullScreen(): void {
    if (signal.aborted || canvas.lifecycle !== "mounted") return;
    // Beside its own scripts, which may have put something else there.
    page
      .evaluate("void (document.fullscreenElement && document.exitFullscreen())", true)
      .catch((error: unknown) => {
        console.error("[webkit] a page did not leave the full screen:", error);
      });
  }

  /** The whole screen, for as long as the page wants it and the user lets it. A
   *  page could draw this desktop there, so it says whose it is first. */
  async function fillScreen(on: boolean): Promise<void> {
    if (!on) {
      leaveFullScreen?.();
      return;
    }
    if (leaveFullScreen || !isShown()) return;
    const over = new AbortController();
    leaveFullScreen = () => {
      over.abort();
      leaveFullScreen = null;
      leavePageFullScreen();
    };
    let siteName: (address: string) => string;
    try {
      ({ siteName } = await import("./questions.ts"));
    } catch (error) {
      console.error("[webkit] a page does not fill the screen:", error);
      if (!over.signal.aborted) leaveFullScreen();
      return;
    }
    if (over.signal.aborted) return;
    if (!isShown()) {
      leaveFullScreen();
      return;
    }
    leaveFullScreen = null;
    const whose = new Box()
      .absolute()
      .top(24)
      .left(0)
      .right(0)
      .flexRow()
      .justify("center")
      .noPointer()
      .child(
        new Text(`${siteName(here.address)} fills the screen. Press Esc to leave.`)
          .padX(12)
          .padY(6)
          .background(windowColor())
          .border(foregroundColor(0.3)),
      );
    const hide = setTimeout(() => whose.hidden(), WHOSE_MS);
    leaveFullScreen = present(canvas, environmentOf(canvas), [whose], () => {
      clearTimeout(hide);
      leaveFullScreen = null;
      if (signal.aborted || canvas.lifecycle !== "mounted") return;
      canvas.focus();
      leavePageFullScreen();
    });
    canvas.focus();
  }

  /** A page of the web's, or of a site's, sends nobody to a file. */
  const mayOpen = (address: string) => !leadsToFiles(address) || here.local;

  function heard(event: WebPageEvent): void {
    switch (event.type) {
      case "picture":
        uncover();
        return;
      case "title":
        title = event.title;
        events.title(title);
        return;
      case "location": {
        here = event;
        events.location(placeOf(event.address), changes.classify(event.address, event.behind));
        return;
      }
      case "load":
        if (event.phase === "started") events.status("Loading…");
        else if (event.phase === "finished") {
          events.status("Done");
          // A tab shows its address on that, until it hears a title.
          if (title) events.title(title);
        }
        return;
      case "failed":
        page.html(
          event.identity
            ? failurePage(
                "This page is not safe to open",
                `Its server may not be the real one. ${event.why}`,
                shownAddress(event.address),
              )
            : failurePage("This page did not load", event.why, shownAddress(event.address)),
          "",
          event.address,
        );
        return;
      case "gone":
        console.error("[webkit] a page's process ended:", event.why);
        page.html(
          failurePage(
            "This page stopped",
            `The program that ran it ended: ${event.why}.`,
            shownAddress(here.address),
          ),
          "",
          here.address,
        );
        return;
      case "new-window": {
        const { opened } = event;
        if (!mayOpen(event.address)) {
          if (opened !== null) engine.adopt(opened)?.close();
          return;
        }
        events.newWindow(shownAddress(event.address), opened ?? undefined);
        if (opened !== null)
          setTimeout(() => {
            engine.adopt(opened)?.close();
          }, UNCLAIMED_MS);
        return;
      }
      case "closed":
        events.closed?.();
        return;
      case "console":
        events.console?.(event.error ? "error" : "log", event.text);
        return;
      case "outside":
        if (event.address === RELOAD) page.reload();
        else if (!leadsToFiles(event.address)) void openOutside(event.address);
        else if (mayOpen(event.address)) page.load(engineAddress(event.address));
        return;
      case "downloaded":
        void downloaded(event.path, event.why);
        return;
      case "context-menu":
        openMenu(event);
        return;
      case "fullscreen":
        void fillScreen(event.on);
        return;
      case "asked":
        // What asks the user is a window of this app's.
        if (event.about.type !== "menu") leaveFullScreen?.();
        return;
      // Not a browser's: a bridge it has not.
      case "progress":
      case "message":
      case "cursor":
      case "text-input":
      case "asked-over":
    }
  }

  /** The user is being asked about another program: one at a time. */
  let opening = false;
  async function openOutside(asked: string): Promise<void> {
    if (opening) return;
    opening = true;
    try {
      await confirmedOutside(asked);
    } finally {
      opening = false;
    }
  }
  async function confirmedOutside(asked: string): Promise<void> {
    const { dispatchUrl, hasScheme } = await import("../../system/urls.ts");
    const outside = outsideAddress(asked);
    if (!outside) {
      console.warn("[webkit] a page's link was not opened:", asked);
      return;
    }
    const { scheme, address } = outside;
    if (hasScheme(scheme)) {
      const { mayOpenApp } = await import("./questions.ts");
      const by = { canvas, owner: owner(), signal, address: here.address };
      const answer = await mayOpenApp(scheme, address, by);
      if (answer !== true) {
        if (answer) events.status(answer);
        return;
      }
    }
    // One nobody opens says so itself.
    await dispatchUrl(address);
  }

  async function downloaded(path: string, why: string): Promise<void> {
    const { notify } = await import("../../system/notify.ts");
    const name = path.replace(/^.*\//, "");
    notify(why ? `“${name}” was not saved: ${why}` : `“${name}” is saved`);
  }

  function openMenu(event: Extract<WebPageEvent, { type: "context-menu" }>): void {
    const { left, top } = canvas.measure();
    // Shown addresses go back to the engine as it knows them.
    const known = new Map<string, string>();
    const shown = (address: string) => {
      const url = shownAddress(address);
      known.set(url, address);
      return url;
    };
    const engineOf = (url: string) => known.get(url) ?? url;
    showContextMenuAt(
      {
        x: event.x,
        y: event.y,
        pageUrl: shown(here.address),
        canBack: here.back,
        canForward: here.forward,
        flags: {
          link: event.link !== "",
          image: event.image !== "",
          media: event.media !== "",
          selection: event.selection !== "",
          editable: event.editable,
        },
        linkUrl: shown(event.link),
        linkText: event.linkText,
        imageUrl: shown(event.image),
        mediaUrl: shown(event.media),
        selectionText: event.selection,
      },
      {
        back: () => {
          page.back();
        },
        forward: () => {
          page.forward();
        },
        reload: () => {
          page.reload();
        },
        selectAll: () => {
          page.edit("SelectAll");
        },
        copyText: async (text) =>
          (await import("../../system/clipboard.ts")).writeSystemClipboardRaw(text),
        cut: () => {
          page.edit("Cut");
        },
        paste: () => pasteInto(page),
        navigate: (url) => {
          if (mayOpen(url)) page.load(engineOf(url));
        },
        newWindow: (url) => {
          if (mayOpen(url)) events.newWindow(url);
        },
        saveUrl: (url) => {
          if (mayOpen(url)) page.download(engineOf(url));
        },
      },
      { x: left + event.x, y: top + event.y },
      environmentOf(canvas),
    );
  }

  const shown = pageCanvas(host, canvas, owner);
  shown.open(page, { asks: true, heard });
  const go = (to: EngineSurfaceLoad) => {
    host.opened();
    changes.sent();
    shown.sent();
    page.load(engineAddress(to.url, to.pubkey));
  };
  if (!taken) go(load);

  return {
    ownsStatus: true,
    load: go,
    reload: () => {
      shown.sent();
      page.reload();
    },
    back: () => {
      shown.sent();
      page.back();
    },
    forward: () => {
      shown.sent();
      page.forward();
    },
    evaluate: (js) => page.evaluate(js),
    park(parked) {
      if (parked) leaveFullScreen?.();
      shown.show(!parked);
    },
    dispose() {
      leaveFullScreen?.();
      shown.dispose();
      return Promise.resolve();
    },
  };
}
