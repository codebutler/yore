// Retained WebView widget (#950).

import { effect, type ReadSignal } from "../../../std/signal.ts";
import type { WebViewMessage } from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type { WebViewMessage } from "../../../platform/renderer/types.ts";

export class WebView extends Widget {
  constructor() {
    super("web-view");
  }

  source(value: string | null): this {
    return this.content({ webSource: value ?? undefined, webDocument: undefined });
  }

  bindSource(value: ReadSignal<string | null>): this {
    return this.own(effect(() => this.source(value.get())));
  }

  document(value: string): this {
    return this.content({ webSource: undefined, webDocument: value });
  }

  sandbox(value: string): this {
    return this.content({ webSandbox: value });
  }

  referrerPolicy(value: "no-referrer"): this {
    return this.content({ webReferrerPolicy: value });
  }

  override onLink(handler: (href: string) => void): this {
    return this.onWebViewNavigationEvent((event) => {
      if (event.navigation.type === "link") handler(event.navigation.href);
    });
  }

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
