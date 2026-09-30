// omnia/content.ts — the reading pane (issue #438). Articles render as a
// StyledDocument in a MarkdownView (article-document.ts converts the disc's
// HTML); the Home splash, which is art rather than an article, is composed
// from toolkit widgets over the link model store.ts builds. The Images-disc
// notice is an ordinary toolkit widget the document embeds.
//
// Figure/nation-media hydration and dictionary lookup stay value-only in
// reader-host.ts.

import {
  Box,
  Button,
  EmptyState,
  Icon,
  Label,
  MarkdownView,
  each,
  signal,
  computed,
  autoLength,
  ch,
  percent,
  px,
  accentColor,
  foregroundColor,
  type DocumentLook,
  type DocumentResource,
  type ReadSignal,
  Style,
} from "../../sdk/gui/toolkit.ts";
import { isMobile } from "../../sdk/system/environment.ts";
import type { HomeAction, HomeLink } from "./store.ts";
import { xrefTitle, type OmniaArticle, type ReaderResource } from "./article-document.ts";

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
  /** Render the Home splash with these Contents links. */
  loadHome(links: readonly HomeLink[]): void;
  /** Hide the content, showing the "Select an entry to read." placeholder. */
  showEmpty(): void;
}

/** The image states among the reader's resources (the notice is not one). */
function images(state: ReadonlyMap<string, ReaderResource>): DocumentResource[] {
  const out: DocumentResource[] = [];
  for (const [key, value] of state)
    if (value.state === "ready") {
      if (value.source !== undefined) out.push({ key, state: "ready", source: value.source });
    } else out.push({ key, state: value.state });
  return out;
}

/** One Contents link: a rule at the left, a bold label over an italic
 *  descriptor; hovering anywhere on it turns the rule and label accent. */
function homeLink(link: HomeLink, onAction: (action: HomeAction) => void): Box {
  return (
    new Box()
      .relative()
      .flexCol()
      .items("stretch")
      // The 3px rule plus 12px of air before the text.
      .padL(15)
      .cursor("pointer")
      .semantics({ role: "link", label: `${link.title}: ${link.detail}` })
      .onClick(() => onAction(link.action))
      // The rule and the label are direct children, so parentHover fires
      // wherever the pointer is on the link.
      .child(
        new Box()
          .absolute()
          .left(0)
          .top(0)
          .bottom(0)
          .w(3)
          .background(foregroundColor(0.35))
          .parentHover(new Style().background(accentColor())),
      )
      .child(
        new Label(link.title)
          .size(19)
          .weight("bold")
          .foreground(foregroundColor(0.92))
          .parentHover(new Style().foreground(accentColor())),
      )
      .child(new Label(link.detail).size(15).italic().foreground(foregroundColor(0.65)))
  );
}

/** The Home "Contents" splash: an Encarta-style serif wordmark and edition
 *  mark over a faint line engraving, then the Contents links. The engraving
 *  is a foreground-tinted glyph, so it follows light/dark and the accent. */
function homeSplash(
  links: ReadSignal<readonly HomeLink[]>,
  onAction: (action: HomeAction) => void,
): Box {
  const markSize = isMobile() ? 44 : 64;
  const art = new Icon("omnia-engraving")
    .absolute()
    .right(-40)
    .bottom(-30)
    .w(percent(58))
    .maxW(420)
    // A square the width sets (an Icon's default height is one line).
    .h(autoLength())
    .aspectRatio(1)
    .foreground(foregroundColor())
    .opacity(0.1)
    .noPointer()
    .ariaHidden();
  const wordmark = new Box()
    .flexRow()
    .items("baseline")
    .child(
      new Label("OMNIA")
        .serif()
        .size(markSize)
        .lineHeight(1)
        .letterSpacing(4 / markSize)
        .foreground(foregroundColor(0.92)),
    )
    .child(
      new Label("1911")
        .serif()
        .size(markSize)
        .lineHeight(1)
        .letterSpacing(0)
        .mL(10)
        .foreground(accentColor()),
    );
  const head = new Box()
    .relative()
    .mB(34)
    .child(wordmark)
    .child(
      new Label("encyclopedia")
        .serif()
        .italic()
        .size(26)
        // The line box the splash was laid out for (Instrument Serif's
        // normal line height is taller), so the links sit where they did.
        .lineHeight(px(30))
        .letterSpacing(6 / 26)
        .mT(2)
        .foreground(foregroundColor(0.6)),
    );
  const contents = each(
    links,
    (link) => homeLink(link, onAction),
    new Box()
      .relative()
      .flexCol()
      .gap(16)
      .maxW(ch(60))
      .semantics({ role: "navigation", label: "Contents" }),
  );
  return new Box()
    .relative()
    .flexCol()
    .padY(40)
    .padX(44)
    .clip()
    .child(art)
    .child(head)
    .child(contents);
}

export function createOmniaContent(hooks: OmniaContentHooks): OmniaContent {
  const mode = signal<"empty" | "article" | "home">("empty");
  const shown = computed(() => mode.get() !== "empty");

  const homeLinks = signal<readonly HomeLink[]>([]);
  const splash = homeSplash(homeLinks, (action) => {
    if (action.type === "section") hooks.onSection(action.key);
    else if (action.type === "xref") hooks.onXref(action.title);
    else hooks.onRandom();
  }).bindHidden(computed(() => mode.get() !== "home"));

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
    .bindEnabled(computed(() => notice.get().state === "ready"))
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
    .background(accentColor(0.08))
    .bindHidden(computed(() => notice.get().state === "hidden"))
    .child(
      new Label().foreground(foregroundColor(0.8)).bindText(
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
    .embed("figure-notice", noticeBox)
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
    .child(splash);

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
    loadHome(links) {
      homeLinks.set(links);
      mode.set("home");
    },
    showEmpty() {
      mode.set("empty");
    },
  };
}
