// omnia/content.ts — the web-content rendering seam (issue #438). Owns
// everything that turns corpus/store data into the reading pane's rendered
// HTML: the content stylesheet (article/figure/quote/definition-popover/
// splash rules — previously a chunk of view.ts's OMNIA_CSS, adopted at the
// whole-app-shadow level), the HtmlView widget that hosts that content inside
// its OWN nested shadow root, and mapping the HtmlView's delegated click
// intents back to the view's navigation callbacks. Splash HTML *assembly*
// (the data side — article counts, the Article of the Day pick) stays in
// store.ts; this module just wraps it for rendering.
//
// Figure/nation-media hydration and dictionary lookup stay value-only in
// reader-host.ts. HtmlView's private renderer realizes keyed resources,
// word hit-testing, popover placement, and dismissal.

import {
  Box,
  EmptyState,
  HtmlView,
  signal,
  computed,
  type HtmlDocumentResource,
  type ReadSignal,
} from "../../../sdk/gui/toolkit.ts";
import { isMobile } from "../../../sdk/system/environment/internal/mobile.ts";
import { escapeHtml } from "./sections.ts";
import { homeSplashHtml } from "./store.ts";

export { homeSplashHtml };

// Content-driven styling the fluent methods can't express: the rendered
// corpus markup (article/figure/quote/definition/ingredients/chronicle),
// the Home splash, and the definition popover. A straight carry of the
// classic sheet's content rules, now adopted into the HtmlView's own nested
// shadow root instead of the whole app's — so it can no longer leak onto (or
// be leaked onto by) anything outside the reading pane's rendered content.
const CONTENT_CSS = `
.omnia-article,
.omnia-article * {
  -webkit-user-select: text;
  user-select: text;
}
.omnia-article h1 {
  font-size: 22px;
  margin: 0 0 10px;
  border-bottom: 1px solid rgb(var(--c-fg) / 0.2);
  padding-bottom: 6px;
}
.omnia-article p {
  margin: 0 0 10px;
  line-height: 1.5;
  max-width: 62ch;
}
.omnia-article a[data-xref] {
  color: rgb(var(--c-accent) / 1);
  cursor: var(--cursor-pointer);
  text-decoration: underline;
  text-decoration-style: dotted;
}
.omnia-fig {
  margin: 0 0 14px;
  max-width: 62ch;
  text-align: center;
}
.omnia-fig img {
  max-width: 100%;
  height: auto;
  border: 1px solid rgb(var(--c-fg) / 0.25);
  background: rgb(var(--c-fg) / 0.04);
}
.omnia-fig figcaption {
  margin-top: 4px;
  font-size: 13px;
  font-style: italic;
  color: rgb(var(--c-fg) / 0.7);
  text-align: center;
}
.omnia-fig img[data-yore-resource-state="loading"],
.omnia-fig img[data-yore-resource-state="hidden"],
.omnia-fig img[data-yore-resource-state="missing"],
.omnia-nation-media img[data-yore-resource-state="loading"],
.omnia-nation-media img[data-yore-resource-state="hidden"],
.omnia-nation-media img[data-yore-resource-state="missing"] {
  display: none;
}
.omnia-fig:has(img[data-yore-resource-state="missing"])::after {
  content: "Figure not available on this disc.";
  display: block;
  margin-top: 4px;
  font-size: 12px;
  font-style: italic;
  color: rgb(var(--c-fg) / 0.5);
}
.omnia-fig-cta {
  display: none;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0 0 14px;
  padding: 8px 10px;
  max-width: 62ch;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: rgb(var(--c-accent) / 0.08);
}
.omnia-fig-cta[data-yore-resource-state="ready"],
.omnia-fig-cta[data-yore-resource-state="loading"],
.omnia-fig-cta[data-yore-resource-state="missing"] {
  display: flex;
}
.omnia-fig-install-busy,
.omnia-fig-install-failed,
.omnia-fig-cta[data-yore-resource-state="loading"] .omnia-fig-install-idle,
.omnia-fig-cta[data-yore-resource-state="missing"] .omnia-fig-install-idle {
  display: none;
}
.omnia-fig-cta[data-yore-resource-state="loading"] .omnia-fig-install-busy,
.omnia-fig-cta[data-yore-resource-state="missing"] .omnia-fig-install-failed {
  display: inline;
}
.omnia-fig-cta[data-yore-resource-state="loading"] button,
.omnia-fig-cta[data-yore-resource-state="missing"] button {
  pointer-events: none;
  opacity: 0.6;
}
.omnia-fig-cta span {
  color: rgb(var(--c-fg) / 0.8);
}
.omnia-nation-media {
  float: right;
  width: 200px;
  margin: 0 0 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.omnia-nation-media img {
  width: 100%;
  height: auto;
  border: 1px solid rgb(var(--c-fg) / 0.25);
  background: rgb(var(--c-fg) / 0.04);
}
.omnia-nation-media .omnia-flag {
  max-height: 134px;
  object-fit: contain;
}
.omnia-defn {
  margin: 0 0 12px;
  line-height: 1.5;
  max-width: 62ch;
}
.omnia-quote {
  margin: 0 0 8px;
  line-height: 1.5;
  max-width: 62ch;
  font-size: 17px;
}
.omnia-source {
  margin: 0;
  color: rgb(var(--c-fg) / 0.65);
  font-style: italic;
  max-width: 62ch;
}
.omnia-ingredients {
  margin: 0 0 14px;
  padding: 10px 14px 10px 30px;
  max-width: 62ch;
  list-style: square;
  background: rgb(var(--c-accent) / 0.07);
  border-left: 3px solid rgb(var(--c-accent) / 0.5);
}
.omnia-ingredients li {
  margin: 2px 0;
  line-height: 1.4;
}
.omnia-chronicle-head {
  margin: 16px 0 4px;
}
.omnia-splash {
  position: relative;
  height: 100%;
  padding: 40px 44px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.omnia-splash-art {
  position: absolute;
  right: -40px;
  bottom: -30px;
  width: min(58%, 420px);
  height: auto;
  color: rgb(var(--c-fg) / 1);
  opacity: 0.1;
  pointer-events: none;
}
.omnia-splash-head {
  position: relative;
  z-index: 1;
  margin-bottom: 34px;
}
.omnia-wordmark {
  font-family: Georgia, "Times New Roman", serif;
  font-size: 64px;
  font-weight: 400;
  line-height: 1;
  letter-spacing: 4px;
  color: rgb(var(--c-fg) / 0.92);
}
.omnia-edition {
  font-size: 64px;
  letter-spacing: 0;
  margin-left: 10px;
  color: rgb(var(--c-accent) / 1);
}
.omnia-subtitle {
  font-family: Georgia, "Times New Roman", serif;
  font-style: italic;
  font-size: 26px;
  letter-spacing: 6px;
  color: rgb(var(--c-fg) / 0.6);
  margin-top: 2px;
}
.omnia-contents {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 60ch;
}
.omnia-link {
  display: block;
  padding-left: 12px;
  border-left: 3px solid rgb(var(--c-fg) / 0.35);
  cursor: var(--cursor-pointer);
  text-decoration: none;
  color: inherit;
}
.omnia-link:hover {
  border-left-color: rgb(var(--c-accent) / 1);
}
.omnia-link strong {
  display: block;
  font-size: 19px;
  font-weight: 700;
  color: rgb(var(--c-fg) / 0.92);
}
.omnia-link:hover strong {
  color: rgb(var(--c-accent) / 1);
}
.omnia-link em {
  font-style: italic;
  font-size: 15px;
  color: rgb(var(--c-fg) / 0.65);
}
:host([mobile]) .omnia-wordmark,
:host([mobile]) .omnia-edition {
  font-size: 44px;
}
.omnia-defn-pop-word {
  font-weight: 700;
  font-size: 16px;
  margin-bottom: 4px;
  color: rgb(var(--c-accent) / 1);
}
.omnia-defn-pop-content .omnia-defn {
  margin: 0;
  font-size: 14px;
}`;

export interface OmniaContentHooks {
  onSection(key: string): void;
  onRandom(): void;
  onXref(title: string): void;
  onInstallFigures(): void;
}

export interface OmniaContent {
  /** Mount this in the reading-pane layout. */
  pane: Box;
  /** True while the HtmlView (vs. the empty placeholder) is showing. */
  shown: ReadSignal<boolean>;
  /** The rendered-content widget. Value-only hydration stays in reader-host.ts. */
  webview: HtmlView;
  /** Render a section entry: title + body HTML, scrolled to the top. */
  loadEntry(title: string, html: string, resources: readonly HtmlDocumentResource[]): void;
  /** Render the Home splash. */
  loadHome(html: string): void;
  /** Hide the content, showing the "Select an entry to read." placeholder. */
  showEmpty(): void;
}

function wrapArticle(inner: string): string {
  return `<article class="omnia-article">${inner}</article>`;
}

export function createOmniaContent(hooks: OmniaContentHooks): OmniaContent {
  const shown = signal(false);

  const webview = new HtmlView()
    .css(CONTENT_CSS)
    .when(isMobile(), (w) => w.mobileLayout())
    .bindHidden(computed(() => !shown.get()))
    .onIntent(({ name, value }) => {
      if (name === "section") hooks.onSection(value);
      else if (name === "random") hooks.onRandom();
      else if (name === "xref") hooks.onXref(value);
      else if (name === "install-figures") hooks.onInstallFigures();
    });

  // Matches the real OS empty-state inline recipe pixel-for-pixel; retained
  // visibility is renderer-owned, so the hidden state cannot lose to an
  // inline display declaration.
  const empty = new EmptyState("Select an entry to read.").bindHidden(shown);

  const pane = new Box().relative().scrollY().padY(18).padX(24).child(empty).child(webview);

  return {
    pane,
    shown,
    webview,
    loadEntry(title, html, resources) {
      webview.loadHtml(wrapArticle(`<h1>${escapeHtml(title)}</h1>${html}`), resources);
      shown.set(true);
      pane.scrollTo(0, 0);
    },
    loadHome(html) {
      webview.loadHtml(wrapArticle(html));
      shown.set(true);
    },
    showEmpty() {
      shown.set(false);
    },
  };
}
