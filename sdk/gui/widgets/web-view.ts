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
}

/** Trusted, in-process rendered document content. The closed profile selects a
 * renderer-private stylesheet; links cross back as href values only. */
