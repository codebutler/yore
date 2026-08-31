// Retained HtmlDocument widget (#950).

import { RWidget } from "./widget.ts";

export class RHtmlDocument extends RWidget {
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
