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
// Real DOM work the click/HTML model can't express — figure/nation-media
// hydration off the disc, the definition popover's DOM lifecycle, dblclick
// word lookup — stays in reader-host.js, which now operates on this HtmlView's
// nested content root (via the inherited `.hostEl()` escape hatch) instead of
// the app's own shadow root, so the popover's DOM AND its CSS both live
// inside the same isolated boundary. This module is DOM-free like the rest
// of the app (see .claude/rules/gui-apps.md) — HTML is handed to
// `HtmlView.loadHtml()` as a string; nothing here touches `document` or a
// widget's `.el`.

import {
  Box,
  EmptyState,
  HtmlView,
  signal,
  computed,
  type ReadSignal,
} from "../../../sdk/gui/toolkit.ts";
import { isMobile } from "../../mobile.ts";
import { escapeHtml } from "./sections.ts";
import type { Host } from "../../../sdk/platform/dom.ts";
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
.omnia-fig-missing img {
  display: none;
}
.omnia-fig-note {
  margin-top: 4px;
  font-size: 12px;
  font-style: italic;
  color: rgb(var(--c-fg) / 0.5);
}
.omnia-fig-cta {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0 0 14px;
  padding: 8px 10px;
  max-width: 62ch;
  border: 1px solid rgb(var(--c-accent) / 0.4);
  background: rgb(var(--c-accent) / 0.08);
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
.omnia-defn-pop {
  position: fixed;
  z-index: 50;
  max-height: 260px;
  overflow-y: auto;
  padding: 10px 12px;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-fg) / 0.4);
  box-shadow: 2px 2px 0 rgb(var(--c-fg) / 0.25);
}
.omnia-defn-pop-word {
  font-weight: 700;
  font-size: 16px;
  margin-bottom: 4px;
  color: rgb(var(--c-accent) / 1);
}
.omnia-defn-pop .omnia-defn {
  margin: 0;
  font-size: 14px;
}`;

export interface OmniaContentHooks {
  onSection(key: string): void;
  onRandom(): void;
  onXref(title: string): void;
}

export interface OmniaContent {
  /** Mount this in the reading-pane layout. */
  pane: Box;
  /** True while the HtmlView (vs. the empty placeholder) is showing. */
  shown: ReadSignal<boolean>;
  /** Hand a DOM-side host module the HtmlView's opaque host handle (`.hostEl`
   *  escape hatch) — `el.shadowContent()` is the nested content root to

   *  query/mutate/append into. */
  hostEl(fn: (el: Host) => void): void;
  /** Render a section entry: title + body HTML, scrolled to the top. */
  loadEntry(title: string, html: string): void;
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
    .when(isMobile(), (w) => w.attr("mobile", ""))
    .bindHidden(computed(() => !shown.get()))
    .onIntent(({ name, value }) => {
      if (name === "section") hooks.onSection(value);
      else if (name === "random") hooks.onRandom();
      else if (name === "xref") hooks.onXref(value);
    });

  // Matches the real OS <yore-empty>'s plain/inline look pixel-for-pixel and
  // leaves `display` alone (osStyle's non-overlay variant), so the
  // `bindHidden` toggle below — a bare `hidden` attribute, same as before —
  // keeps working.
  const empty = new EmptyState().osStyle().text("Select an entry to read.").bindHidden(shown);

  const pane = new Box().relative().scrollY().padY(18).padX(24).child(empty).child(webview);

  return {
    pane,
    shown,
    hostEl: (fn) => webview.hostEl(fn),
    loadEntry(title, html) {
      webview.loadHtml(wrapArticle(`<h1>${escapeHtml(title)}</h1>${html}`));
      shown.set(true);
      pane.resetScroll(0);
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
