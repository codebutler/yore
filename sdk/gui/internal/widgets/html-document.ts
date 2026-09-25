// Retained HtmlDocument widget (#950).

import { Widget } from "./widget.ts";

export class HtmlDocument extends Widget {
  constructor(profile: "markdown") {
    super("html-document");
    this.content({ htmlProfile: profile });
  }

  document(html: string): this {
    return this.content({ htmlDocument: html });
  }

  loadHtml(html: string): this {
    return this.document(html);
  }

  onLink(handler: (href: string) => void): this {
    return this.onLinkEvent((event) => {
      handler(event.href);
      return { type: "consume" };
    });
  }
}
