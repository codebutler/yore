// The frame a WebView shows its page in.
//
// Usually that is the widget's own <iframe>, where it stands. A page with an
// origin of its own is the exception in a window that is drawn into a canvas:
// the browser draws no such page into one, it leaves the box empty
// (docs/repros/html-canvas-frames.html). Its page loads in a second frame,
// which lies over the desktop's canvas; the compositor keeps that at the
// widget's box, cut to what no other window covers (`showCanvasPage`). The
// widget's own frame stays behind for the layout, its border and background.
import { canvasHolds, hostsEnabled, showCanvasPage, type CanvasPageShape } from "./compositor.ts";
import { sandboxTokens } from "./web-view-document.ts";
import { wireIframeNav, type PageNavigation } from "./web-view-navigation.ts";

/** What a frame loads: an address, or a document's own text. */
export type FramePage =
  | { readonly src: string }
  | { readonly srcdoc: (hasScripts: boolean) => string };

export interface WebViewFrameEvents {
  load(): void;
  navigation(navigation: PageNavigation): void;
  message(data: unknown): void;
}

export class WebViewFrame {
  readonly #place: HTMLIFrameElement;
  #sandbox = sandboxTokens(undefined);
  #page: FramePage | null = null;
  #events: WebViewFrameEvents | null = null;
  #above: { readonly frame: HTMLIFrameElement; readonly remove: () => void } | null = null;
  /** Its page waits until the widget stands somewhere. */
  #waiting: { readonly stop: () => void } | null = null;
  readonly #ends: (() => void)[] = [];

  constructor(place: HTMLIFrameElement) {
    this.#place = place;
  }

  /** The frame with the page in it. */
  get frame(): HTMLIFrameElement {
    return this.#above?.frame ?? this.#place;
  }

  /** The flags the next page loads with. */
  sandbox(tokens: string): void {
    this.#sandbox = tokens;
    // Flags are read as a load starts.
    this.frame.setAttribute("sandbox", tokens);
  }

  show(page: FramePage | null): void {
    this.#page = page;
    this.#waiting?.stop();
    this.#waiting = null;
    if (!page || !hostsEnabled() || this.#sandbox.split(" ").includes("allow-same-origin")) {
      this.#fillPlace();
      return;
    }
    if (this.#above) {
      fill(this.#above.frame, this.#sandbox, page);
      return;
    }
    if (this.#place.isConnected) this.#settle();
    else this.#waitForPlace();
  }

  listen(events: WebViewFrameEvents): void {
    this.#events = events;
    const load = () => {
      // Otherwise it is the empty frame that loaded.
      if (!this.#above && !this.#waiting) events.load();
    };
    const message = (event: MessageEvent) => {
      // Both are null for a sender that is gone and a frame that is out.
      if (event.source && event.source === this.frame.contentWindow) events.message(event.data);
    };
    // Focus that arrives at the widget's own frame belongs to its page.
    const focus = () => {
      const root = this.#place.getRootNode();
      if (this.#above && (root instanceof ShadowRoot || root instanceof Document))
        if (root.activeElement === this.#place) this.#above.frame.focus();
    };
    // Its links are listened to before anyone hears that it is there.
    const unlisten = wireIframeNav(this.#place, (navigation) => {
      events.navigation(navigation);
    });
    this.#place.addEventListener("load", load);
    window.addEventListener("message", message);
    window.addEventListener("blur", focus);
    this.#ends.push(unlisten, () => {
      this.#place.removeEventListener("load", load);
      window.removeEventListener("message", message);
      window.removeEventListener("blur", focus);
    });
  }

  post(message: unknown, transfer: readonly Transferable[]): void {
    // A page that listens runs scripts, so its origin has no name to address.
    this.frame.contentWindow?.postMessage(message, "*", [...transfer]);
  }

  dispose(): void {
    this.#waiting?.stop();
    this.#waiting = null;
    this.#above?.remove();
    this.#above = null;
    for (const end of this.#ends.splice(0)) end();
  }

  #fillPlace(): void {
    this.#above?.remove();
    this.#above = null;
    fill(this.#place, this.#sandbox, this.#page);
  }

  /** A page is loaded once, where it will stay: a frame that is moved loads
   *  again, and its scripts would run twice. */
  #settle(): void {
    if (!canvasHolds(this.#place)) {
      this.#fillPlace();
      return;
    }
    // Empty, and of the desktop's origin: a frame with one of its own can end
    // the browser's tab as a window's effect captures it, empty or not
    // (docs/repros/drawelementimage-iframe-crash.html).
    fill(this.#place, "allow-same-origin", null);
    const frame = document.createElement("iframe");
    frame.style.cssText =
      "position:fixed;margin:0;padding:0;border:0;background:transparent;visibility:hidden";
    frame.addEventListener("load", () => {
      if (this.#above?.frame === frame) this.#events?.load();
    });
    const stop = showCanvasPage(frame, this.#place, (shape) => {
      placePage(frame, this.#place, shape);
    });
    this.#above = {
      frame,
      remove: () => {
        stop();
        frame.remove();
      },
    };
    fill(frame, this.#sandbox, this.#page);
  }

  #waitForPlace(): void {
    // A window is put in its place in the task it is mounted in, so the next
    // frame knows. One that is built and shown later has a size by then.
    const settle = () => {
      if (!this.#place.isConnected) return;
      this.#waiting?.stop();
      this.#waiting = null;
      this.#settle();
    };
    const next = requestAnimationFrame(settle);
    const size = new ResizeObserver(settle);
    size.observe(this.#place);
    this.#waiting = {
      stop: () => {
        cancelAnimationFrame(next);
        size.disconnect();
      },
    };
  }
}

function fill(frame: HTMLIFrameElement, sandbox: string, page: FramePage | null): void {
  if (frame.getAttribute("sandbox") !== sandbox) frame.setAttribute("sandbox", sandbox);
  if (page && "src" in page) {
    frame.removeAttribute("srcdoc");
    frame.src = page.src;
    return;
  }
  if (frame.hasAttribute("src")) frame.removeAttribute("src");
  if (page) frame.srcdoc = page.srcdoc(sandbox.split(" ").includes("allow-scripts"));
  else if (frame.hasAttribute("srcdoc")) frame.removeAttribute("srcdoc");
}

/** What was written last: a browser gives a clip back in its own spelling. */
const written = new WeakMap<HTMLIFrameElement, Map<string, string>>();

/** Puts the page where its widget is seen, or nowhere. Compared before each
 *  write: this runs in every frame of the desktop that is drawn. */
function placePage(
  frame: HTMLIFrameElement,
  place: HTMLIFrameElement,
  shape: CanvasPageShape | null,
): void {
  const last = written.get(frame) ?? new Map<string, string>();
  written.set(frame, last);
  const set = (name: string, value: string) => {
    if (last.get(name) === value) return;
    last.set(name, value);
    frame.style.setProperty(name, value);
  };
  if (!shape?.parts.length) {
    set("visibility", "hidden");
    return;
  }
  const { box, parts } = shape;
  set("left", `${String(box.left)}px`);
  set("top", `${String(box.top)}px`);
  set("width", `${String(box.width)}px`);
  set("height", `${String(box.height)}px`);
  set("opacity", String(shape.alpha));
  set("pointer-events", shape.pointer ? "auto" : "none");
  const path = parts
    .map(({ left, top, width, height }) => {
      const x = left - box.left;
      const y = top - box.top;
      return `M${String(x)} ${String(y)}h${String(width)}v${String(height)}h${String(-width)}z`;
    })
    .join("");
  // It cuts presses too: what lies over the page gets its own.
  set("clip-path", `path("${path}")`);
  if (frame.inert !== shape.inert) frame.inert = shape.inert;
  const label = place.getAttribute("aria-label");
  if (label !== frame.getAttribute("aria-label")) {
    if (label === null) frame.removeAttribute("aria-label");
    else frame.setAttribute("aria-label", label);
  }
  set("visibility", "visible");
}
