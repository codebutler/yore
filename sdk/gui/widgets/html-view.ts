// Retained trusted HtmlView widget (#950).

import { RWidget } from "./widget.ts";

export interface RHtmlIntent {
  readonly name: string;
  readonly value: string;
}

/** Isolated trusted HTML with value-only navigation and data intents. */
export class RHtmlView extends RWidget {
  constructor() {
    super("html-document");
  }

  mobileLayout(): this {
    return this.content({ htmlMobile: true });
  }

  css(styles: string): this {
    return this.content({ htmlStyles: styles });
  }

  loadHtml(html: string): this {
    return this.content({ htmlDocument: html });
  }

  onIntent(handler: (intent: RHtmlIntent) => void): this {
    return this.onHtmlIntentEvent((event) => {
      handler(event.intent);
      return { type: "consume" };
    });
  }

  onLink(handler: (href: string) => void): this {
    return this.onLinkEvent((event) => {
      handler(event.href);
      return { type: "consume" };
    });
  }
}
