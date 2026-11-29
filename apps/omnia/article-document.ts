// Omnia's disc articles → a StyledDocument (sdk/gui/styled-document.ts).
//
// The discs carry HTML built offline by scripts/omnia/ingest-*.mjs from a
// small, fixed vocabulary: paragraphs (some with a section class), `h2`,
// the Cookbook's ingredient list, EB1911 figures, the Factbook's flag and
// locator map, and inline `strong`/`em`/`sup`/`a[data-xref]`. This converts
// exactly that vocabulary to styled blocks — no DOM, so it runs headless —
// and turns image paths into resource keys the reader resolves on demand.
// Anything outside the vocabulary keeps its text.

import { Color } from "../../sdk/std/color.ts";
import { run, type Run } from "../../sdk/gui/styled-text.ts";
import type { Block, StyledDocument } from "../../sdk/gui/styled-document.ts";

export interface ReaderAsset {
  readonly key: string;
  readonly path: string;
}

export interface OmniaArticle {
  readonly document: StyledDocument;
  readonly figures: readonly ReaderAsset[];
  readonly nations: readonly ReaderAsset[];
  /** The "N figures on the Omnia Images disc" notice's embed key, when the
   *  article has figures. */
  readonly figureNoticeKey: string | null;
  /** Every resource's current state, keyed; the reader updates it. */
  readonly state: Map<string, ReaderResource>;
}

/** An image's state, or the notice's (shown, installing, failed, hidden). */
export type ReaderResource =
  | { readonly state: "ready"; readonly source?: string }
  | { readonly state: "loading" | "missing" | "hidden" };

/** The `omnia:` address of an in-article cross-reference. */
export function xrefHref(title: string): string {
  return `omnia:xref?title=${encodeURIComponent(title)}`;
}

/** The cross-referenced title an `omnia:` address names, or null. */
export function xrefTitle(href: string): string | null {
  const match = /^omnia:xref\?title=(.*)$/.exec(href);
  const title = match?.[1];
  return title === undefined ? null : decodeURIComponent(title);
}

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

function requiredCapture(match: RegExpExecArray, index: number, label: string): string {
  const value = match[index];
  if (value === undefined) throw new Error(`Missing ${label} capture`);
  return value;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
};

function decode(text: string): string {
  return text.replace(/&(#\d+|#x[\da-f]+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#")
      return String.fromCodePoint(
        name[1] === "x" || name[1] === "X"
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10),
      );
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function attributes(source: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of source.matchAll(/([a-z-]+)\s*=\s*(["'])(.*?)\2/gi))
    out.set(
      requiredCapture(match, 1, "attribute name").toLowerCase(),
      decode(requiredCapture(match, 3, "attribute value")),
    );
  return out;
}

type Token =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "open" | "close";
      readonly tag: string;
      readonly attrs: Map<string, string>;
    };

function tokenize(html: string): Token[] {
  const out: Token[] = [];
  const pattern = /<(\/?)([a-z][a-z0-9]*)([^>]*)>/gi;
  let at = 0;
  for (const match of html.matchAll(pattern)) {
    if (match.index > at) out.push({ type: "text", text: decode(html.slice(at, match.index)) });
    out.push({
      type: requiredCapture(match, 1, "tag slash") ? "close" : "open",
      tag: requiredCapture(match, 2, "tag name").toLowerCase(),
      attrs: attributes(requiredCapture(match, 3, "tag attributes")),
    });
    at = match.index + match[0].length;
  }
  if (at < html.length) out.push({ type: "text", text: decode(html.slice(at)) });
  return out;
}

/** Paragraph classes → spacing and run formatting (apps/omnia/content.ts's
 *  former CONTENT_CSS, as values). */
function paragraphFor(className: string, text: Run): Block {
  switch (className) {
    case "omnia-defn":
      return { kind: "paragraph", text, spacing: { after: 12 } };
    case "omnia-quote":
      return { kind: "paragraph", text: text.size(17 / 16), spacing: { after: 8 } };
    case "omnia-source":
      return {
        kind: "paragraph",
        text: text.italic().color(Color.foreground, 0.65),
        spacing: { after: 0 },
      };
    case "omnia-chronicle-head":
      return { kind: "paragraph", text, spacing: { before: 16, after: 4 } };
    default:
      return { kind: "paragraph", text, spacing: { after: 10 } };
  }
}

const H2_SPACING = { before: 17.43, after: 17.43 };

const INLINE = new Set(["strong", "b", "em", "i", "sup", "sub", "a", "span", "br"]);

/** A disc article as a styled document with its title as the heading. */
export function articleDocument(title: string, html: string): OmniaArticle {
  const figures: ReaderAsset[] = [];
  const nations: ReaderAsset[] = [];
  const blocks: Block[] = [{ kind: "heading", level: 1, text: run(title) }];
  const tokens = tokenize(html);

  // Inline frames: each open inline tag collects its children.
  type Frame = { tag: string; attrs: Map<string, string>; parts: (string | Run)[] };
  let frames: Frame[] = [];
  let paragraphClass: string | null = null;
  let listItems: Run[] | null = null;
  let inItem = false;
  let figure: { source: string; alt: string; caption: Run | null } | null = null;
  let inCaption = false;
  let nationMedia = false;
  let heading = false;

  const root = (): Frame => requiredAt(frames, 0, "Article root frame");
  const startText = () => {
    frames = [{ tag: "", attrs: new Map(), parts: [] }];
  };
  const endText = (): Run => {
    const value = frames.length ? closeFrames() : run();
    frames = [];
    return value;
  };
  const closeFrames = (): Run => {
    while (frames.length > 1)
      closeInline(requiredAt(frames, frames.length - 1, "Article frame").tag);
    return run(...root().parts);
  };
  const wrap = (frame: Frame): Run => {
    const inner = run(...frame.parts);
    switch (frame.tag) {
      case "strong":
      case "b":
        return inner.bold();
      case "em":
      case "i":
        return inner.italic();
      case "sup":
        return inner.baseline("super").size(0.83);
      case "sub":
        return inner.baseline("sub").size(0.83);
      case "a": {
        const xref = frame.attrs.get("data-xref");
        return xref ? inner.color(Color.accent).underline("dotted").link(xrefHref(xref)) : inner;
      }
      default:
        return inner;
    }
  };
  const closeInline = (tag: string) => {
    let index = frames.length - 1;
    while (index > 0 && requiredAt(frames, index, "Article frame").tag !== tag) index--;
    if (index <= 0) return;
    while (frames.length > index) {
      const frame = frames.pop();
      const parent = frames[frames.length - 1];
      if (!frame || !parent) throw new Error("Inline article frame stack is malformed");
      parent.parts.push(wrap(frame));
    }
  };
  const loose = (text: string) => {
    // Text outside any block (between tags, or an unwrapped fragment); only
    // inside text does a lone space count.
    if (!text.trim() && !frames.length) return;
    if (!frames.length) {
      startText();
      paragraphClass = "";
    }
    const frame = requiredAt(frames, frames.length - 1, "Article text frame");
    frame.parts.push(text);
  };
  const flushParagraph = () => {
    if (!frames.length) return;
    const text = endText();
    // A section heading gets a browser h2's space: 0.83em of its 1.5em.
    if (heading) blocks.push({ kind: "heading", level: 2, text, spacing: H2_SPACING });
    else if (text.text.trim()) blocks.push(paragraphFor(paragraphClass ?? "", text));
    paragraphClass = null;
    heading = false;
  };
  const pushFigure = () => {
    if (!figure) return;
    blocks.push({
      kind: "image",
      source: figure.source,
      alt: figure.alt,
      ...(figure.caption ? { caption: figure.caption } : {}),
    });
    figure = null;
  };

  for (const token of tokens) {
    if (token.type === "text") {
      if (figure && !inCaption) continue;
      if (listItems && !inItem) continue;
      if (nationMedia) continue;
      loose(token.text.replace(/\s+/g, " "));
      continue;
    }
    const { tag, attrs } = token;
    if (token.type === "open") {
      if (INLINE.has(tag)) {
        if (tag === "br") loose("\n");
        else {
          if (!frames.length) {
            startText();
            paragraphClass = "";
          }
          frames.push({ tag, attrs, parts: [] });
        }
        continue;
      }
      switch (tag) {
        case "p":
          flushParagraph();
          startText();
          paragraphClass = attrs.get("class") ?? "";
          break;
        case "h1":
        case "h2":
        case "h3":
          flushParagraph();
          startText();
          heading = true;
          break;
        case "ul":
          flushParagraph();
          listItems = [];
          break;
        case "li":
          inItem = true;
          startText();
          break;
        case "figure":
          flushParagraph();
          figure = { source: "", alt: "", caption: null };
          break;
        case "figcaption":
          inCaption = true;
          startText();
          break;
        case "div":
          if ((attrs.get("class") ?? "").includes("omnia-nation-media")) {
            flushParagraph();
            nationMedia = true;
          }
          break;
        case "img": {
          const path = attrs.get("data-omnia-img");
          const nationPath = attrs.get("data-omnia-nation");
          if (path !== undefined && figure) {
            const key = `figure:${String(figures.length)}`;
            figures.push({ key, path });
            figure.source = key;
            figure.alt = attrs.get("alt") ?? "";
          } else if (nationPath !== undefined) {
            const key = `nation:${String(nations.length)}`;
            nations.push({ key, path: nationPath });
            blocks.push({
              kind: "image",
              source: key,
              alt: attrs.get("alt") ?? "",
              // A flag fits a 134px box; the locator map takes its height.
              float: (attrs.get("class") ?? "").includes("omnia-flag")
                ? { width: 200, maxHeight: 134 }
                : { width: 200 },
            });
          }
          break;
        }
      }
      continue;
    }
    // close
    if (INLINE.has(tag)) {
      closeInline(tag);
      continue;
    }
    switch (tag) {
      case "p":
      case "h1":
      case "h2":
      case "h3":
        flushParagraph();
        break;
      case "li":
        if (listItems && frames.length) listItems.push(endText());
        inItem = false;
        break;
      case "ul":
        if (listItems)
          blocks.push({
            kind: "quote",
            callout: true,
            blocks: [
              {
                kind: "list",
                ordered: false,
                marker: "square",
                items: listItems.map((text) => ({
                  blocks: [{ kind: "paragraph", text } as const],
                })),
              },
            ],
          });
        listItems = null;
        break;
      case "figcaption":
        if (figure) figure.caption = endText();
        inCaption = false;
        break;
      case "figure":
        pushFigure();
        break;
      case "div":
        nationMedia = false;
        break;
    }
  }
  flushParagraph();
  pushFigure();

  // The Images-disc notice sits before the first figure.
  const figureNoticeKey = figures.length ? "figure-notice" : null;
  if (figureNoticeKey) {
    const first = blocks.findIndex((block) => block.kind === "image" && !block.float);
    blocks.splice(first < 0 ? 1 : first, 0, { kind: "embed", key: figureNoticeKey });
  }
  const state = new Map<string, ReaderResource>();
  for (const asset of [...figures, ...nations]) state.set(asset.key, { state: "loading" });
  if (figureNoticeKey) state.set(figureNoticeKey, { state: "hidden" });
  return { document: { blocks }, figures, nations, figureNoticeKey, state };
}
