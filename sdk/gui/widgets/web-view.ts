// Retained WebView widget (#950).

import { effect, type ReadSignal } from "../reactive.ts";
import { RWidget } from "./widget.ts";

export class RWebView extends RWidget {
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

  onLink(handler: (href: string) => void): this {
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
  onMessage(handler: (message: unknown) => void): this {
    return this.onWebViewMessageEvent((event) => handler(event.message));
  }

  /** Post a value to this frame's current same-origin document. */
  postMessage(message: unknown, transfer: readonly Transferable[] = []): this {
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
