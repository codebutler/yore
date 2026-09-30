// Retained WebView widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import type { WebViewMessage } from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type { WebViewMessage } from "../../../platform/renderer/types.ts";

/**
 * A web page in a box: an address or an HTML document, sandboxed. Links and
 * form submissions come back as events instead of navigating the desktop.
 *
 * @example
 * ```wren
 * import "gui/content" for WebView
 * var page = WebView.new().document("<h1>Hello</h1>")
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

  /** What the page may do, as the browser's sandbox flags (`allow-scripts allow-forms`…); none by default. */
  sandbox(value: string): this {
    return this.content({ webSandbox: value });
  }

  /** Sends no referrer with the page's requests. */
  referrerPolicy(value: "no-referrer"): this {
    return this.content({ webReferrerPolicy: value });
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

  /** Receive messages only from this frame's current same-origin document. */
  onMessage(handler: (message: WebViewMessage) => void): this {
    return this.onWebViewMessageEvent((event) => handler(event.message));
  }

  /** Post a value to this frame's current same-origin document. */
  postMessage(message: WebViewMessage, transfer: readonly ArrayBuffer[] = []): this {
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
