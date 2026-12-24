// Retained WebView widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import type {
  WebViewMessage,
  WebViewSandbox,
  WidgetEvent,
} from "../../../platform/renderer/types.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import { heldPage, mentionsWebContent } from "../web-page.ts";
import { WebPictures } from "../web-pictures.ts";
import type { Notice } from "./notice.ts";
import { Widget, widgetDesignMode, windowColor } from "./widget.ts";
import { Box } from "./box.ts";
import { Canvas } from "./canvas.ts";
import { EmptyState } from "./empty-state.ts";
import { Window } from "./window.ts";
import type { WebContentPage, WebContentSession } from "../engine-sessions.ts";
import { Listeners } from "../listeners.ts";
import { subscribed } from "../listeners.ts";

/** A message as JSON, or undefined when it carries binary data or `undefined`. */
function jsonMessage(message: WebViewMessage): JsonValue | undefined {
  if (message === undefined || message instanceof ArrayBuffer) return undefined;
  if (message === null || typeof message !== "object") return message;
  if (Array.isArray(message)) {
    const items: JsonValue[] = [];
    for (const item of message as readonly WebViewMessage[]) {
      const json = jsonMessage(item);
      if (json === undefined) return undefined;
      items.push(json);
    }
    return items;
  }
  const record: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(message)) {
    const json = jsonMessage(value);
    if (json === undefined) return undefined;
    record[key] = json;
  }
  return record;
}

export type { WebViewMessage, WebViewSandbox } from "../../../platform/renderer/types.ts";

/** A link followed or a form submitted in the page. */
type WebViewNavigation = Extract<WidgetEvent, { type: "web-view-navigation" }>["navigation"];

type ShownPage =
  | { readonly url: string }
  | { readonly document: string; readonly desktopChrome?: boolean };

export interface WebViewDocumentOptions {
  /** Give an embedded document the desktop's content colours and scrollbars. */
  readonly desktopChrome?: boolean;
}

/**
 * A web page in a box: an address or an HTML document. Links and form
 * submissions come back as events instead of navigating the desktop; a link
 * nobody listens for opens as one in a text does.
 *
 * @example
 * ```wren
 * import "gui/content" for WebView
 * var page = WebView.new().sandbox({}).document("<h1>Hello</h1>")
 * page.onLink {|e| System.print(e.href) }
 * ```
 *
 * @wren-control icon=globe size=320x200 min=80x60 event=Load
 * @wren-category Content
 */
export class WebView extends Widget {
  /** What it shows, for a renderer that has no web content of its own: the
   *  desktop's web engine then draws the page on a Canvas inside the view. */
  #page: ShownPage | null = null;
  /** What a document loads from the web waits for the user (`pictureBar`). */
  readonly #web = new WebPictures();
  #sandbox: WebViewSandbox | undefined;
  #bordered = true;
  #engine: {
    readonly starting: AbortController;
    readonly canvases: Canvas[];
    session: WebContentSession | null;
  } | null = null;
  #engineMode = false;
  /** Counts page changes, so a page set while the engine started is shown. */
  #revision = 0;
  #overlay: EmptyState | null = null;
  readonly #navigation = new Set<(navigation: WebViewNavigation) => void>();
  readonly #links = new Listeners<(href: string) => void>();
  readonly #loads = new Listeners<() => void>();
  readonly #messages = new Set<(message: WebViewMessage) => void>();

  /** An empty view. */
  constructor() {
    super("web-view");
    this.#onNavigation((navigation) => {
      if (navigation.type === "link") this.#follow(navigation.href);
    });
    this.afterMount(() => {
      if (this.rendererShowsWebContent()) return;
      this.#engineMode = true;
      this.relative().clip();
      this.onResize((sample) => {
        if (sample.id === this.id)
          for (const canvas of this.#engine?.canvases ?? [])
            canvas.w(sample.width).h(sample.height);
      });
      this.#show();
    });
    this.own(() => {
      this.#engine?.starting.abort();
      void this.#engine?.session?.dispose();
      this.#engine = null;
    });
  }

  /** What is shown of the page given: a designer, and a view whose picture bar
   *  was not answered, load nothing from the web. */
  #shown(): ShownPage | null {
    const page = this.#page;
    const design = widgetDesignMode(this);
    if (!page || (!design && !this.#web.holds())) return page;
    if ("document" in page) return { ...page, document: heldPage(page.document) };
    return design ? null : page;
  }

  #apply(): this {
    const page = this.#shown();
    this.#revision++;
    this.content({
      webSource: page && "url" in page ? page.url : undefined,
      webDocument: page && "document" in page ? page.document : undefined,
      webDesktopChrome: page && "document" in page && page.desktopChrome ? true : undefined,
    });
    this.#show();
    return this;
  }

  protected override designModeChanged(value: boolean): void {
    super.designModeChanged(value);
    if (this.#page) this.#apply();
  }

  /**
   * For documents somebody else wrote (`document`): from now on nothing in them
   * is loaded from the web, and this is the bar that says so. It shows only
   * while the document has something there; its Show Pictures loads it in this
   * view from then on. Place it above the view. A page shown by its address
   * (`source`) is not held.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Box
   * import "gui/content" for WebView
   * var page = WebView.new().sandbox({})
   * var pane = Box.new().flow("column").children([page.pictureBar(), page])
   * page.document("<img src='https://example.com/map.png'>")
   * ```
   */
  pictureBar(): Notice {
    const text = this.#page && "document" in this.#page ? this.#page.document : null;
    const bar = this.#web.bar(text !== null && mentionsWebContent(text), () => {
      this.#apply();
    });
    if (text !== null) this.#apply();
    return bar;
  }

  /**
   * Whose the documents given from now on are, for the picture bar: `key`
   * tells people apart and `name` is shown. A yes there covers the documents
   * of that one only. Say it before the document.
   *
   * @example
   * ```wren
   * import "gui/toolkit" for Box
   * import "gui/content" for WebView
   * var page = WebView.new().sandbox({})
   * var pane = Box.new().flow("column").children([page.pictureBar(), page])
   * page.documentFrom("ada", "Ada").document("<img src='https://example.com/map.png'>")
   * ```
   */
  documentFrom(key: string, name: string): this {
    this.#web.next(key, name);
    return this;
  }

  #current(): WebContentPage | null {
    const page = this.#shown();
    if (!page) return null;
    // The kernel holds back only what it sends to the renderer.
    const held = this.beforeWebAccess({
      ...("url" in page ? { webSource: page.url } : { webDocument: page.document }),
    });
    if (held.webSource !== undefined) return { url: held.webSource, sandbox: this.#sandbox };
    // Of a page by its address, what is said in its place.
    const chrome = "url" in page || page.desktopChrome === true;
    return held.webDocument === undefined
      ? null
      : {
          document: held.webDocument,
          sandbox: this.#sandbox,
          ...(chrome ? { desktopChrome: true } : {}),
        };
  }

  protected override webAccessAnswered(): void {
    super.webAccessAnswered();
    this.#show();
  }

  #showOverlay(message: string | null): void {
    if (!message) {
      this.#overlay?.hidden();
      return;
    }
    if (!this.#overlay) {
      this.#overlay = new EmptyState(message, { variant: "overlay" })
        .background(windowColor())
        .p(16)
        .size(14);
      this.child(this.#overlay);
    }
    this.#overlay.text(message).hidden(false);
  }

  /** Engine mode: shows the current page, starting the engine on the first. */
  #show(): void {
    if (!this.#engineMode) return;
    const page = this.#current();
    if (!page) {
      this.#engine?.session?.show({ document: "", sandbox: this.#sandbox });
      return;
    }
    if (this.#engine) {
      this.#engine.session?.show(page);
      return;
    }
    // Only a view on a host starts its host's web engine; a headless mount (a
    // design-time preview) has none. A later mount on a host shows the page
    // (afterMount).
    const services = this.hostServices;
    if (!services) {
      this.#showOverlay("This view needs a desktop to show a page.");
      return;
    }
    const factory = services.sessions?.webContent() ?? null;
    if (!factory) {
      console.error("[web-view] this host offers no web engine for this renderer");
      this.#showOverlay("This desktop has no web engine.");
      return;
    }
    const stage = new Box().absolute().inset(0);
    this.child(stage);
    const canvases: Canvas[] = [];
    const layer = (): Canvas => {
      const box = this.measureLayout();
      const canvas = new Canvas().absolute().inset(0).w(box.width).h(box.height);
      canvases.push(canvas);
      stage.child(canvas);
      return canvas;
    };
    const canvas = layer().opaque().tabIndex(0).capturesInput().keepFocused().noOutline();
    const revision = this.#revision;
    const engine = {
      starting: new AbortController(),
      canvases,
      session: null as WebContentSession | null,
    };
    this.#engine = engine;
    this.#showOverlay(`Loading ${factory.label}…`);
    const owner = (): Window | null => {
      for (let node = this.parent; node; node = node.parent)
        if (node instanceof Window) return node;
      return null;
    };
    factory
      .start(
        canvas,
        page,
        {
          overlay: (message) => {
            this.#showOverlay(message);
          },
          loaded: () => {
            for (const handler of this.#loads.values()) handler();
          },
          link: (href) => {
            for (const handler of this.#navigation) handler({ type: "link", href });
          },
          form: (verb, fields, action) => {
            for (const handler of this.#navigation) handler({ type: "form", verb, fields, action });
          },
          message: (message) => {
            for (const handler of this.#messages) handler(message);
          },
        },
        engine.starting.signal,
        { layer: () => layer().noPointer(), owner },
      )
      .then(
        (session) => {
          if (engine.starting.signal.aborted) return void session.dispose();
          engine.session = session;
          // A page set while the engine started.
          const latest = this.#current();
          if (this.#revision !== revision)
            session.show(latest ?? { document: "", sandbox: this.#sandbox });
        },
        (error: unknown) => {
          if (engine.starting.signal.aborted) return;
          this.#showOverlay(`Error: ${error instanceof Error ? error.message : String(error)}`);
          // The next page tries again (a cancelled first-use install).
          stage.dispose();
          this.#engine = null;
        },
      );
  }

  /** Shows the page at an address (null: nothing). */
  source(value: string | null): this {
    this.#page = value === null ? null : { url: value };
    this.#web.shows(() => false);
    return this.#apply();
  }

  /** The address shown, or null where it shows none (or HTML text). */
  getSource(): string | null {
    return this.#page && "url" in this.#page ? this.#page.url : null;
  }

  /** Follows a signal with the address. */
  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  /** Shows HTML text; desktopChrome asks the host to style its embedded page. */
  document(value: string, options: WebViewDocumentOptions = {}): this {
    this.#page = { document: value, ...(options.desktopChrome ? { desktopChrome: true } : {}) };
    this.#web.shows(() => mentionsWebContent(value));
    return this.#apply();
  }

  /** Follows a signal with the HTML text shown (see `document`); give the view its sandbox first. */
  bindDocument(value: ReadSignal<string>): this {
    return this.own(effect(() => this.document(value.get())));
  }

  /**
   * Sandboxes the page: it may do only what `permits` allows (`{}` allows
   * nothing — no scripts, a unique origin, no forms). A view never
   * sandboxed lets the page run scripts and submit forms.
   *
   * A page that runs scripts always has an origin of its own: it cannot
   * read the desktop's storage or files, nor load the site's own scripts.
   */
  sandbox(permits: WebViewSandbox | null): this {
    // Applies from the next page, as an iframe's sandbox attribute does.
    this.#sandbox =
      permits === null
        ? undefined
        : {
            ...(permits.scripts ? { scripts: true } : {}),
            ...(permits.sameOrigin ? { sameOrigin: true } : {}),
            ...(permits.forms ? { forms: true } : {}),
          };
    return this.content({ webSandbox: this.#sandbox });
  }

  /** What the page may do, or null where the view was never sandboxed (it may run scripts and submit forms). */
  getSandbox(): WebViewSandbox | null {
    return this.#sandbox ?? null;
  }

  #onNavigation(handler: (navigation: WebViewNavigation) => void): this {
    this.#navigation.add(handler);
    return this.onWebViewNavigationEvent((event) => {
      handler(event.navigation);
    });
  }

  /** A page scrolls inside the view, so Fill sets no floor at its width
   *  (a browser's iframe would otherwise hold it at 300 pixels). */
  protected override fillsWithoutContentFloor(): boolean {
    return true;
  }

  /**
   * Draws the frame around the page (true, the default) or none, for a
   * page that sits flush in its pane.
   *
   * @wren-design
   * @wren-default true
   */
  bordered(value = true): this {
    this.#bordered = value;
    return value ? this.paint({ border: undefined }) : this.noBorder();
  }

  /** Whether the page has a frame around it. */
  isBordered(): boolean {
    return this.#bordered;
  }

  override onLink(handler: (href: string) => void): this {
    this.#links.add(handler);
    return this;
  }

  /** A link in the page was pressed. One that is not a whole address means
   *  nothing outside the page. */
  #follow(href: string): void {
    const handlers = this.#links.values();
    for (const handler of handlers) handler(href);
    if (!handlers.length && URL.canParse(href)) this.environment?.services.links.open(href);
  }

  /**
   * A form in the page was submitted: its method, fields and action address.
   *
   * @wren-design
   */
  onForm(
    handler: (
      method: "GET" | "POST",
      fields: Readonly<Record<string, string>>,
      action: string,
    ) => void,
  ): this {
    return this.#onNavigation((navigation) => {
      if (navigation.type === "form")
        handler(navigation.verb, navigation.fields, navigation.action);
    });
  }

  /**
   * The page finished loading.
   *
   * @wren-design
   */
  onLoad(handler: () => void): this {
    this.#loads.add(handler);
    return this.onWebViewLoadEvent(() => {
      handler();
    });
  }

  /**
   * A message from the page (`parent.postMessage(value, "*")`): a String,
   * Num, Bool, null, List or Map. A message carrying binary data is not
   * reported here.
   */
  onMessage(handler: (message: JsonValue) => void): this {
    const deliver = (raw: WebViewMessage) => {
      const message = jsonMessage(raw);
      if (message !== undefined) handler(message);
    };
    this.#messages.add(deliver);
    subscribed(() => {
      this.#messages.delete(deliver);
    });
    return this.onWebViewMessageEvent((event) => {
      deliver(event.message);
    });
  }

  /** Posts a value (a String, Num, Bool, null, List or Map) to the page's own document. */
  postMessage(message: JsonValue): this {
    return this.postMessageWithTransfer(message, []);
  }

  /**
   * Posts a message that may carry binary data, handing the `transfer`
   * buffers over to the page instead of copying them (a ROM's bytes).
   *
   * @wren-ts-only It hands binary buffers to the page without copying them; a script's values
   * cross as JSON, so Wren uses postMessage.
   */
  postMessageWithTransfer(message: WebViewMessage, transfer: readonly ArrayBuffer[]): this {
    if (this.#engineMode) {
      this.#engine?.session?.postMessage(message);
      return this;
    }
    this.invokeRenderer({
      type: "web-view-post-message",
      id: this.id,
      message,
      transfer,
    });
    return this;
  }
}

/** Trusted, in-process rendered document content. The closed profile selects a
 * renderer-private stylesheet; links cross back as href values only. */
