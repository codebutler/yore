// Omnia's semantic reader controller. Raw article strings are rewritten to
// keyed HtmlView resources; the retained renderer privately realizes those
// resources and owns word hit-testing/popover placement. No native node or
// selector crosses into the application.

import type { HtmlDocumentResource, HtmlView } from "../../../sdk/gui/toolkit.ts";
import { CancelError } from "../../../sdk/system/packages.ts";
import { readURL } from "../../../sdk/system/files.ts";
import { corpusBase, escapeHtml, imagesBase, imagesInstalled } from "./sections.ts";
import { prepareReaderDocument, type ReaderDocumentState } from "./reader-document.ts";

export function createReaderHost(
  webview: HtmlView,
  hooks: {
    lookup: (word: string) => Promise<{ html: string } | null>;
    isCurrent: (token: number) => boolean;
    activeKey: () => string;
    isHome: () => boolean;
  },
) {
  let active: ReaderDocumentState | null = null;

  const publish = (document: ReaderDocumentState): void => {
    if (active === document) webview.resources([...document.state.values()]);
  };

  const setResource = (document: ReaderDocumentState, resource: HtmlDocumentResource): void => {
    document.state.set(resource.key, resource);
    publish(document);
  };

  const current = (token: number, document: ReaderDocumentState): boolean =>
    active === document && hooks.isCurrent(token);

  async function hydrateNationMedia(token: number, document: ReaderDocumentState): Promise<void> {
    if (!document.nations.length) return;
    let base: string;
    try {
      base = await corpusBase();
    } catch {
      return;
    }
    if (!current(token, document)) return;
    for (const asset of document.nations) {
      void readURL(`${base}/nations-media/${asset.path}`).then(
        (source) => {
          if (!current(token, document)) return;
          setResource(
            document,
            source
              ? { key: asset.key, state: "ready", source }
              : { key: asset.key, state: "missing" },
          );
        },
        () => {
          if (current(token, document)) {
            setResource(document, { key: asset.key, state: "missing" });
          }
        },
      );
    }
  }

  async function hydrateFiguresFromBase(
    token: number,
    document: ReaderDocumentState,
    base: string,
  ): Promise<void> {
    if (!current(token, document)) return;
    if (document.figureNoticeKey) {
      setResource(document, { key: document.figureNoticeKey, state: "hidden" });
    }
    const directory = hooks.activeKey();
    for (const asset of document.figures) {
      void readURL(`${base}/${directory}/${asset.path}`).then(
        (source) => {
          if (!current(token, document)) return;
          setResource(
            document,
            source
              ? { key: asset.key, state: "ready", source }
              : { key: asset.key, state: "missing" },
          );
        },
        () => {
          if (current(token, document)) {
            setResource(document, { key: asset.key, state: "missing" });
          }
        },
      );
    }
  }

  async function hydrateFigures(token: number, document: ReaderDocumentState): Promise<void> {
    if (!document.figures.length) return;
    if (!(await imagesInstalled())) {
      if (!current(token, document)) return;
      for (const asset of document.figures) {
        document.state.set(asset.key, { key: asset.key, state: "hidden" });
      }
      if (document.figureNoticeKey) {
        document.state.set(document.figureNoticeKey, {
          key: document.figureNoticeKey,
          state: "ready",
        });
      }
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
    setResource(document, {
      key: document.figureNoticeKey,
      state: "loading",
    });
    let base: string;
    try {
      base = await imagesBase();
    } catch (error) {
      if (!current(token, document)) return;
      setResource(document, {
        key: document.figureNoticeKey,
        state: error instanceof CancelError ? "ready" : "missing",
      });
      return;
    }
    await hydrateFiguresFromBase(token, document, base);
  }

  webview.onWordDoubleClick(async ({ word, x, y }) => {
    if (hooks.isHome() || !/^[A-Za-z][A-Za-z'-]{1,30}$/.test(word)) return;
    const document = active;
    if (!document) return;
    const result = await hooks.lookup(word);
    if (active !== document || hooks.isHome()) return;
    webview.openPopover(
      `<div class="omnia-defn-pop-content"><div class="omnia-defn-pop-word">${escapeHtml(word)}</div>${
        result ? result.html : `<p class="omnia-defn">Not in Webster's 1913.</p>`
      }</div>`,
      { x, y, width: 280 },
    );
  });

  return {
    prepareEntry(source: string): ReaderDocumentState {
      return prepareReaderDocument(source);
    },
    hydrateEntry(token: number, document: ReaderDocumentState): void {
      active = document;
      void hydrateFigures(token, active);
      void hydrateNationMedia(token, active);
    },
    installFigures,
    clearEntry(): void {
      active = null;
      webview.closePopover();
    },
    closePopover(): void {
      webview.closePopover();
    },
    hasPopover(): boolean {
      return webview.hasPopover();
    },
  };
}
