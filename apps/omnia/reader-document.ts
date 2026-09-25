import type { HtmlDocumentResource } from "../../../sdk/gui/toolkit.ts";

export interface ReaderAsset {
  readonly key: string;
  readonly path: string;
}

export interface OmniaReaderDocument {
  readonly html: string;
  readonly resources: readonly HtmlDocumentResource[];
}

export interface ReaderDocumentState extends OmniaReaderDocument {
  readonly figures: readonly ReaderAsset[];
  readonly nations: readonly ReaderAsset[];
  readonly figureNoticeKey: string | null;
  readonly state: Map<string, HtmlDocumentResource>;
}

function decodeAttribute(value: string): string {
  return value
    .replace(/&#(\d+);/g, (_match, digits: string) =>
      String.fromCodePoint(Number.parseInt(digits, 10)),
    )
    .replace(/&#x([\da-f]+);/gi, (_match, digits: string) =>
      String.fromCodePoint(Number.parseInt(digits, 16)),
    )
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/** Replace corpus-specific image attributes with renderer-owned resource keys. */
export function prepareReaderDocument(source: string): ReaderDocumentState {
  const figures: ReaderAsset[] = [];
  const nations: ReaderAsset[] = [];
  let html = source.replace(
    /\bdata-omnia-img\s*=\s*(["'])(.*?)\1/gi,
    (_match: string, _quote: string, value: string) => {
      const key = `figure:${figures.length}`;
      figures.push({ key, path: decodeAttribute(value) });
      return `data-yore-resource="${key}"`;
    },
  );
  html = html.replace(
    /\bdata-omnia-nation\s*=\s*(["'])(.*?)\1/gi,
    (_match: string, _quote: string, value: string) => {
      const key = `nation:${nations.length}`;
      nations.push({ key, path: decodeAttribute(value) });
      return `data-yore-resource="${key}"`;
    },
  );

  const figureNoticeKey = figures.length ? "figure-notice" : null;
  if (figureNoticeKey) {
    const count = figures.length;
    const notice = `<div class="omnia-fig-cta" data-yore-resource="${figureNoticeKey}">
      <span>${count} figure${count === 1 ? "" : "s"} available on the Omnia Images disc.</span>
      <button data-install-figures=""><span class="omnia-fig-install-idle">Install figures</span><span class="omnia-fig-install-busy">Installing…</span><span class="omnia-fig-install-failed">Install failed</span></button>
    </div>`;
    const firstFigure = html.search(/<figure\b(?=[^>]*\bomnia-fig\b)[^>]*>/i);
    html =
      firstFigure < 0
        ? `${notice}${html}`
        : `${html.slice(0, firstFigure)}${notice}${html.slice(firstFigure)}`;
  }

  const state = new Map<string, HtmlDocumentResource>();
  for (const asset of figures) state.set(asset.key, { key: asset.key, state: "loading" });
  for (const asset of nations) state.set(asset.key, { key: asset.key, state: "loading" });
  if (figureNoticeKey) {
    state.set(figureNoticeKey, { key: figureNoticeKey, state: "hidden" });
  }
  const document: ReaderDocumentState = {
    html,
    figures,
    nations,
    figureNoticeKey,
    state,
    resources: [...state.values()],
  };
  return document;
}
