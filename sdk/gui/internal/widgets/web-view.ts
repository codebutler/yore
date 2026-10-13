// Retained WebView widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import type { WebViewMessage, WebViewSandbox } from "../../../platform/renderer/types.ts";
import type { JsonValue } from "../../../std/json-value.ts";
import { Widget } from "./widget.ts";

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

/**
 * A web page in a box: an address or an HTML document. Links and form
 * submissions come back as events instead of navigating the desktop.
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
  /** An empty view. */
  constructor() {
    super("web-view");
  }

  /** Shows the page at an address (null: nothing). */
  source(value: string | null): this {
    return this.content({ webSource: value ?? undefined, webDocument: undefined });
  }

  /** Follows a signal with the address. */
  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  /** Shows an HTML document given as text (instead of an address). */
  document(value: string): this {
    return this.content({ webSource: undefined, webDocument: value });
  }

  /**
   * Sandboxes the page: it may do only what `permits` allows (`{}` allows
   * nothing — no scripts, a unique origin, no forms). A view never
   * sandboxed runs the page with the desktop's own permissions.
   */
  sandbox(permits: WebViewSandbox): this {
    return this.content({
      webSandbox: {
        ...(permits.scripts ? { scripts: true } : {}),
        ...(permits.sameOrigin ? { sameOrigin: true } : {}),
        ...(permits.forms ? { forms: true } : {}),
      },
    });
  }

  override onLink(handler: (href: string) => void): this {
    return this.onWebViewNavigationEvent((event) => {
      if (event.navigation.type === "link") handler(event.navigation.href);
    });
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
    return this.onWebViewNavigationEvent((event) => {
      if (event.navigation.type === "form") {
        handler(event.navigation.verb, event.navigation.fields, event.navigation.action);
      }
    });
  }

  /**
   * The page finished loading.
   *
   * @wren-design
   */
  onLoad(handler: () => void): this {
    return this.onWebViewLoadEvent(() => handler());
  }

  /**
   * A message from the page's own document (same origin only): a String,
   * Num, Bool, null, List or Map. A message carrying binary data is not
   * reported here.
   */
  onMessage(handler: (message: JsonValue) => void): this {
    return this.onWebViewMessageEvent((event) => {
      const message = jsonMessage(event.message);
      if (message !== undefined) handler(message);
    });
  }

  /** Posts a value (a String, Num, Bool, null, List or Map) to the page's own document. */
  postMessage(message: JsonValue): this {
    return this.postMessageWithTransfer(message, []);
  }

  /**
   * Posts a message that may carry binary data, handing the `transfer`
   * buffers over to the page instead of copying them (a ROM's bytes).
   */
  postMessageWithTransfer(message: WebViewMessage, transfer: readonly ArrayBuffer[]): this {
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
