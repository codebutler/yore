// Retained trusted HtmlView widget (#950).

import type {
  HtmlDocumentPopover,
  HtmlDocumentResource,
} from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type { HtmlDocumentPopover, HtmlDocumentResource };

export interface HtmlIntent {
  readonly name: string;
  readonly value: string;
}

export interface HtmlWord {
  readonly word: string;
  readonly x: number;
  readonly y: number;
}

/** Isolated trusted HTML with value-only navigation and data intents. */
export class HtmlView extends Widget {
  constructor() {
    super("html-document");
    this.onHtmlPopoverDismissEvent(() => {
      this.closePopover();
      return { type: "ignored" };
    });
  }

  mobileLayout(): this {
    return this.content({ htmlMobile: true });
  }

  css(styles: string): this {
    return this.content({ htmlStyles: styles });
  }

  loadHtml(html: string, resources: readonly HtmlDocumentResource[] = []): this {
    return this.content({ htmlDocument: html, htmlResources: resources, htmlPopover: undefined });
  }

  resources(resources: readonly HtmlDocumentResource[]): this {
    return this.content({ htmlResources: resources });
  }

  openPopover(html: string, position: Omit<HtmlDocumentPopover, "html">): this {
    return this.content({ htmlPopover: { html, ...position } });
  }

  closePopover(): this {
    if (!this.hasPopover()) return this;
    return this.content({ htmlPopover: undefined });
  }

  hasPopover(): boolean {
    return this.snapshot().state.content.htmlPopover !== undefined;
  }

  onIntent(handler: (intent: HtmlIntent) => void): this {
    return this.onHtmlIntentEvent((event) => {
      handler(event.intent);
      return { type: "consume" };
    });
  }

  onWordDoubleClick(handler: (sample: HtmlWord) => void): this {
    return this.onHtmlWordEvent((event) => {
      handler({ word: event.word, x: event.x, y: event.y });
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
