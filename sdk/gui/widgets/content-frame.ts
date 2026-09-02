// Retained compatibility frame for the superseded ContentFrame API (#950).

import { WebView } from "./web-view.ts";

export class ContentFrame extends WebView {
  src(url: string): this {
    return this.source(url);
  }

  srcdoc(html: string): this {
    return this.document(html);
  }
}
