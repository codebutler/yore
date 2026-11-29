import { promiseFrom } from "../../sdk/std/promise.ts";
// Omnia's semantic reader controller: turns a disc entry into a styled
// document (article-document.ts), resolves its figures and Factbook media
// from the discs on demand, runs the Images-disc install, and opens the
// dictionary popover on a double-clicked word. Values only — the toolkit
// renders the document and owns word hit-testing and popover placement.

import {
  Box,
  MarkdownView,
  openPopover,
  accentColor,
  foregroundColor,
  windowColor,
  type Popover,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { CancelError } from "../../sdk/system/packages/cancel.ts";
import { readURL } from "../../sdk/system/files.ts";
import { corpusBase, imagesBase, imagesInstalled } from "./sections.ts";
import { articleDocument, type OmniaArticle, type ReaderResource } from "./article-document.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";

export function createReaderHost(
  view: {
    readonly article: MarkdownView;
    setResources(state: ReadonlyMap<string, ReaderResource>): void;
  },
  hooks: {
    lookup: (word: string) => Promise<{ title: string; html: string } | null>;
    isCurrent: (token: number) => boolean;
    activeKey: () => string;
    isHome: () => boolean;
  },
) {
  let active: OmniaArticle | null = null;
  let popover: Popover | null = null;

  const publish = (document: OmniaArticle): void => {
    if (active === document) view.setResources(new Map(document.state));
  };

  const setResource = (document: OmniaArticle, key: string, resource: ReaderResource): void => {
    document.state.set(key, resource);
    publish(document);
  };

  const current = (token: number, document: OmniaArticle): boolean =>
    active === document && hooks.isCurrent(token);

  const load = (token: number, document: OmniaArticle, key: string, path: string): void => {
    void readURL(path).then(
      (source) => {
        if (!current(token, document)) return;
        setResource(document, key, source ? { state: "ready", source } : { state: "missing" });
      },
      () => {
        if (current(token, document)) setResource(document, key, { state: "missing" });
      },
    );
  };

  async function hydrateNationMedia(token: number, document: OmniaArticle): Promise<void> {
    if (!document.nations.length) return;
    let base: string;
    try {
      base = await corpusBase();
    } catch {
      return;
    }
    if (!current(token, document)) return;
    for (const asset of document.nations)
      load(token, document, asset.key, `${base}/nations-media/${asset.path}`);
  }

  function hydrateFiguresFromBase(
    token: number,
    document: OmniaArticle,
    base: string,
  ): Promise<void> {
    return promiseFrom(() => {
      if (!current(token, document)) return;
      if (document.figureNoticeKey)
        setResource(document, document.figureNoticeKey, { state: "hidden" });
      const directory = hooks.activeKey();
      for (const asset of document.figures)
        load(token, document, asset.key, `${base}/${directory}/${asset.path}`);
    });
  }

  async function hydrateFigures(token: number, document: OmniaArticle): Promise<void> {
    if (!document.figures.length) return;
    if (!(await imagesInstalled())) {
      if (!current(token, document)) return;
      for (const asset of document.figures) document.state.set(asset.key, { state: "hidden" });
      if (document.figureNoticeKey)
        document.state.set(document.figureNoticeKey, { state: "ready" });
      publish(document);
      return;
    }
    let base: string;
    try {
      base = await imagesBase();
    } catch {
      return;
    }
    await hydrateFiguresFromBase(token, document, base);
  }

  async function installFigures(token: number): Promise<void> {
    const document = active;
    if (!document?.figureNoticeKey || !current(token, document)) return;
    setResource(document, document.figureNoticeKey, { state: "loading" });
    let base: string;
    try {
      base = await imagesBase();
    } catch (error) {
      if (!current(token, document)) return;
      setResource(
        document,
        document.figureNoticeKey,
        error instanceof CancelError ? { state: "ready" } : { state: "missing" },
      );
      return;
    }
    await hydrateFiguresFromBase(token, document, base);
  }

  function closePopover(): void {
    popover?.close();
    popover = null;
  }

  view.article.onWordDoubleClick(({ word, x, y }) => {
    const retirement = mountedEnvironmentOf(view.article)?.retirement;
    const completion = (async () => {
      if (hooks.isHome() || !/^[A-Za-z][A-Za-z'-]{1,30}$/.test(word)) return;
      const document = active;
      if (!document) return;
      const result = await hooks.lookup(word);
      const environment = mountedEnvironmentOf(view.article);
      if (active !== document || hooks.isHome() || !environment) return;
      closePopover();
      // Webster's definitions, set tight at 14px like the reader's own.
      const definition = new MarkdownView({
        blocks: articleDocument("", result?.html ?? "<p>Not in Webster's 1913.</p>")
          .document.blocks.slice(1)
          .map((block) =>
            block.kind === "paragraph" ? { ...block, spacing: { after: 0 } } : block,
          ),
      }).look({
        font: null,
        size: 14,
        color: null,
        tracking: null,
        lineHeight: 1.5,
        maxWidth: null,
        measure: null,
        padX: 0,
        padY: 0,
      });
      const content = new Box()
        .flexCol()
        .items("stretch")
        .boxContent()
        .w(280)
        .maxH(260)
        .scrollY()
        .padY(10)
        .padX(12)
        .background(windowColor())
        .border(foregroundColor(0.4))
        .shadow(foregroundColor(0.25), 2, 2, 0)
        .selectable()
        .child(new Text(word).weight("bold").size(16).mB(4).foreground(accentColor()))
        .child(definition);
      popover = openPopover(
        {
          anchor: { left: x, top: y, right: x, bottom: y + 14 },
          content,
        },
        environment,
      ).onDismiss(() => {
        popover = null;
      });
    })();
    if (retirement) retirement.own(completion);
    else
      completion.catch((error: unknown) => {
        console.warn("[omnia] word lookup failed:", error);
      });
  });

  return {
    prepareEntry(title: string, source: string): OmniaArticle {
      return articleDocument(title, source);
    },
    hydrateEntry(token: number, document: OmniaArticle): void {
      active = document;
      void hydrateFigures(token, active);
      void hydrateNationMedia(token, active);
    },
    installFigures,
    clearEntry(): void {
      active = null;
      closePopover();
    },
    closePopover,
    hasPopover(): boolean {
      return popover !== null;
    },
  };
}
