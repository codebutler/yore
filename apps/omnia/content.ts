// omnia/content.ts — the reading pane (issue #438). Articles render as a
// StyledDocument in a MarkdownView (article-document.ts converts the disc's
// HTML); the Home splash, which is art rather than an article, stays trusted
// HTML in an HtmlView with its own small stylesheet. The Images-disc notice
// is an ordinary toolkit widget the document embeds.
//
// Figure/nation-media hydration and dictionary lookup stay value-only in
// reader-host.ts.

import {
  Box,
  Button,
  EmptyState,
  HtmlView,
  Label,
  MarkdownView,
  signal,
  computed,
  ch,
  accentColor,
  foregroundColor,
  type DocumentLook,
  type DocumentResource,
  type ReadSignal,
} from "../../sdk/gui/toolkit.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import { homeSplashHtml } from "./store.ts";
import { xrefTitle, type OmniaArticle, type ReaderResource } from "./article-document.ts";

export { homeSplashHtml };

/** The reader's look: the desktop face at the pane's size, a 62-character
 *  measure, a ruled title. */
const READER_LOOK: Partial<DocumentLook> = {
  font: null,
  size: null,
  color: null,
  tracking: null,
  lineHeight: "normal",
  textLineHeight: 1.5,
  maxWidth: null,
  measure: ch(62),
  padX: 0,
  padY: 0,
  headingFont: null,
  headingColor: null,
  headingTracking: null,
  headingSizes: [22, 21, 18, 16, 14, 13],
  headingGap: [10, 10],
  titleRule: true,
  blockGap: 14,
  listIndent: 16,
  itemSpacing: 2,
  itemLineHeight: 1.4,
  calloutPad: [10, 14, 10, 30],
};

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
`;

export interface OmniaContentHooks {
  onSection(key: string): void;
  onRandom(): void;
  onXref(title: string): void;
  onInstallFigures(): void;
}

export interface OmniaContent {
  /** Mount this in the reading-pane layout. */
  pane: Box;
  /** True while an article or the splash (vs. the empty placeholder) shows. */
  shown: ReadSignal<boolean>;
  /** The article view (links, word double-clicks, resources). */
  article: MarkdownView;
  /** Render a section entry: its styled document, scrolled to the top. */
  loadEntry(article: OmniaArticle): void;
  /** Resource states changed: figures, maps, the Images-disc notice. */
  setResources(state: ReadonlyMap<string, ReaderResource>): void;
  /** Render the Home splash. */
  loadHome(html: string): void;
  /** Hide the content, showing the "Select an entry to read." placeholder. */
  showEmpty(): void;
}

/** The image states among the reader's resources (the notice is not one). */
function images(state: ReadonlyMap<string, ReaderResource>): Map<string, DocumentResource> {
  const out = new Map<string, DocumentResource>();
  for (const [key, value] of state)
    if (value.state !== "ready" || "source" in value) out.set(key, value as DocumentResource);
  return out;
}

export function createOmniaContent(hooks: OmniaContentHooks): OmniaContent {
  const mode = signal<"empty" | "article" | "home">("empty");
  const shown = computed(() => mode.get() !== "empty");

  const webview = new HtmlView()
    .css(CONTENT_CSS)
    .when(isMobile(), (w) => w.mobileLayout())
    .bindHidden(computed(() => mode.get() !== "home"))
    .onIntent(({ name, value }) => {
      if (name === "section") hooks.onSection(value);
      else if (name === "random") hooks.onRandom();
      else if (name === "xref") hooks.onXref(value);
    });

  // The Images-disc notice: hidden until the reader knows the disc is
  // missing; its button follows the install.
  const notice = signal<ReaderResource>({ state: "hidden" });
  const figureCount = signal(0);
  const install = new Button()
    .bindText(
      computed(() =>
        notice.get().state === "loading"
          ? "Installing…"
          : notice.get().state === "missing"
            ? "Install failed"
            : "Install figures",
      ),
    )
    .bindDisabled(computed(() => notice.get().state !== "ready"))
    .onClick(() => hooks.onInstallFigures());
  const noticeBox = new Box()
    .flexRow()
    .wrap()
    .items("center")
    .gap(10)
    .mB(14)
    .padY(8)
    .padX(10)
    // The measure is the notice's text box; padding and border sit outside.
    .boxContent()
    .maxW(ch(62))
    .alignSelf("start")
    .border(accentColor(0.4))
    .bg(accentColor(0.08))
    .bindHidden(computed(() => notice.get().state === "hidden"))
    .child(
      new Label().color(foregroundColor(0.8)).bindText(
        computed(() => {
          const count = figureCount.get();
          return `${count} figure${count === 1 ? "" : "s"} available on the Omnia Images disc.`;
        }),
      ),
    )
    .child(install);

  const article = new MarkdownView()
    .look(READER_LOOK)
    .selectable()
    .bindHidden(computed(() => mode.get() !== "article"))
    .embed((key) => (key === "figure-notice" ? noticeBox : null))
    .onLink((href) => {
      const title = xrefTitle(href);
      if (title !== null) hooks.onXref(title);
    });

  // Matches the real OS empty-state inline recipe pixel-for-pixel; retained
  // visibility is renderer-owned, so the hidden state cannot lose to an
  // inline display declaration.
  const empty = new EmptyState("Select an entry to read.").bindHidden(shown);

  const pane = new Box()
    .relative()
    .scrollY()
    .padY(18)
    .padX(24)
    .child(empty)
    .child(article)
    .child(webview);

  return {
    pane,
    shown,
    article,
    loadEntry(entry) {
      figureCount.set(entry.figures.length);
      notice.set(entry.state.get("figure-notice") ?? { state: "hidden" });
      article.document(entry.document).resources(images(entry.state));
      mode.set("article");
      pane.scrollTo(0, 0);
    },
    setResources(state) {
      notice.set(state.get("figure-notice") ?? { state: "hidden" });
      article.resources(images(state));
    },
    loadHome(html) {
      webview.loadHtml(`<article class="omnia-article">${html}</article>`);
      mode.set("home");
    },
    showEmpty() {
      mode.set("empty");
    },
  };
}
