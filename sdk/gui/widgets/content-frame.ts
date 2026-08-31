// Retained compatibility frame for the superseded ContentFrame API (#950).

import { RWebView } from "./web-view.ts";

export class RContentFrame extends RWebView {
  src(url: string): this {
    return this.source(url);
  }

  srcdoc(html: string): this {
    return this.document(html);
  }
}
