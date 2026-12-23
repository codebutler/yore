// What a rich document may be made of, whoever wrote it: a list of elements,
// attributes, style properties and addresses. Whatever is not on it does not
// reach the editor. An element it has no word for leaves its contents in its
// place; a foreign one (SVG, MathML) leaves its text; one that holds no words
// of a document (a form's fields, a film) leaves nothing.
//
// It is the word processor's vocabulary (`rich-page-vocabulary.ts`, what a
// paste is written in) and the plain elements and measures an older document
// may still hold, which show something and do nothing. Page's own objects,
// FancyText, Clipart and pictures, have a list of their own parts.
//
// Pure: names and values in, verdicts out. The codec (`rich-text-html.ts`)
// applies them to every tree and every string it admits.

import { INERT_ATTRIBUTES, type RichTextVocabulary } from "./rich-page-vocabulary.ts";
import { parseRichStyle } from "./rich-text-style.ts";
import { richTextColorAttribute } from "./rich-text-color-value.ts";

const words = (list: string): ReadonlySet<string> => new Set(list.trim().split(/\s+/u));

/** Removed with everything inside: they hold no words of a document. */
export const WORDLESS_ELEMENTS = words(`
  HEAD TITLE STYLE SCRIPT NOSCRIPT TEMPLATE IFRAME FRAME FRAMESET NOFRAMES OBJECT EMBED PARAM
  INPUT SELECT OPTION OPTGROUP DATALIST TEXTAREA CANVAS VIDEO AUDIO SOURCE TRACK PICTURE MAP AREA
  IMG LINK META BASE`);

/** Block containers that would do something, or hold what does: a plain
 *  block with their contents. */
const PLAIN_BLOCKS = words("FORM FIELDSET LEGEND DETAILS SUMMARY DIALOG");

/** Elements outside the vocabulary that only show their contents. */
const PLAIN_ELEMENTS = words(`
  SECTION ARTICLE HEADER FOOTER MAIN NAV ASIDE FIGURE FIGCAPTION ADDRESS HGROUP SEARCH CENTER
  DL DT DD MENU CAPTION COL COLGROUP WBR
  INS DEL VAR CITE DFN CODE KBD SAMP TT MARK Q ABBR ACRONYM TIME DATA BDI BDO RUBY RB RT RP`);

/** Attributes outside the vocabulary that only measure or name. */
const PLAIN_ATTRIBUTES = words(`
  width height valign nowrap cellpadding cellspacing border bgcolor rules frame scope span
  clear type datetime`);

/** Style properties outside the vocabulary that only lay out or paint the
 *  element's own text and box. */
const PLAIN_PROPERTIES = words(`
  all background border border-top border-right border-bottom border-left border-color border-style
  border-width border-radius border-collapse border-spacing
  padding padding-top padding-right padding-bottom padding-left
  margin-block margin-inline margin-inline-start margin-inline-end
  margin-block-start margin-block-end padding-inline-start padding-inline-end
  width height min-width min-height max-width max-height
  display float clear vertical-align direction unicode-bidi
  font font-variant font-variant-caps font-variant-ligatures font-variant-numeric font-stretch
  font-kerning font-feature-settings letter-spacing word-spacing white-space word-break
  overflow-wrap word-wrap text-indent text-transform text-align-last text-decoration-color
  text-decoration-style text-decoration-thickness text-underline-offset
  list-style list-style-type list-style-position orphans widows caption-side empty-cells
  table-layout cursor user-select`);

/** The functions a style's value may use: colours and sums, never one that
 *  names an address. */
const STYLE_FUNCTIONS = words(`
  rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark var calc min max clamp`);

function plainValue(value: string): boolean {
  const bare = value.replace(/"[^"\\]*"|'[^'\\]*'/gu, "");
  if (/[\\"'<>{}@;]|\/\*/u.test(bare)) return false;
  for (const [, name = ""] of bare.matchAll(/([^\s,()/]*)\s*\(/gu))
    if (!STYLE_FUNCTIONS.has(name.toLowerCase())) return false;
  return true;
}

const spelling = (style: string) => style.replace(/\s+/gu, "").replace(/;+$/u, "").toLowerCase();

/** A style's declarations that are on the list; the style as written when
 *  that is all of it. */
function admittedStyle(source: string, vocabulary: RichTextVocabulary): string {
  const kept = parseRichStyle(source)
    .filter(
      ({ property, value }) =>
        (vocabulary.properties.has(property) ||
          PLAIN_PROPERTIES.has(property) ||
          property.startsWith("--")) &&
        plainValue(value),
    )
    .map(
      ({ property, value, important }) => `${property}: ${value}${important ? " !important" : ""}`,
    )
    .join("; ");
  return spelling(kept) === spelling(source) ? source : kept;
}

// A document says few different styles, many times over, and is admitted
// again after every edit.
const MAX_STYLES = 512;
const styles = new WeakMap<RichTextVocabulary, Map<string, string>>();
function style(source: string, vocabulary: RichTextVocabulary): string {
  let known = styles.get(vocabulary);
  if (!known) {
    known = new Map<string, string>();
    styles.set(vocabulary, known);
  }
  let verdict = known.get(source);
  if (verdict === undefined) {
    verdict = admittedStyle(source, vocabulary);
    if (known.size >= MAX_STYLES) known.clear();
    known.set(source, verdict);
  }
  return verdict;
}

/** What becomes of an HTML element: it stays, becomes a plain block, gives
 *  way to its contents, or goes with them. `tag` is upper case. */
export function admittedElement(
  tag: string,
  vocabulary: RichTextVocabulary,
): "keep" | "block" | "contents" | "nothing" {
  // Clipart and pictures: the policy has already looked at their source.
  if (tag === "IMG") return "keep";
  if (vocabulary.tags.has(tag) || PLAIN_ELEMENTS.has(tag)) return "keep";
  if (PLAIN_BLOCKS.has(tag)) return "block";
  return WORDLESS_ELEMENTS.has(tag) ? "nothing" : "contents";
}

/** The classes a document may name: one plain word each. The desktop's own
 *  all have a hyphen (`px-icon`, `yore-…`) and would paint its chrome. */
const plainClasses = (value: string) =>
  value
    .split(/\s+/u)
    .filter((name) => /^[a-z0-9]+$/iu.test(name))
    .join(" ");

/** An HTML attribute's value as it is admitted, or null when it is not.
 *  Addresses (`href`, and an image's `src`) are the policy's to allow. */
export function admittedAttribute(
  tag: string,
  name: string,
  value: string,
  vocabulary: RichTextVocabulary,
): string | null {
  if (name === "style") return style(value, vocabulary) || null;
  if (name === "class") return plainClasses(value) || null;
  if (name === "id") return /^[\w.:-]{1,128}$/u.test(value) ? value : null;
  if (tag === "IMG")
    return ["src", "alt", "title", "data-clipart-id", "width", "height"].includes(name)
      ? value
      : null;
  if (name === "href") return tag === "A" ? value : null;
  if (name === "target") return tag === "A" && value === "_blank" ? value : null;
  if (name === "rel") return tag === "A" && /^[a-z\s-]*$/iu.test(value) ? value : null;
  return vocabulary.attributes.has(name) ||
    INERT_ATTRIBUTES.has(name) ||
    PLAIN_ATTRIBUTES.has(name) ||
    name === richTextColorAttribute
    ? value
    : null;
}

// ── FancyText ────────────────────────────────────────────────────────────

/** The elements FancyText art is drawn with (`sdk/lib/internal/fancy-text.ts`),
 *  and the ones the same art could hold and only draw. */
const ART_ELEMENTS = words(`
  svg defs g text tspan textPath path rect circle ellipse line polyline polygon
  linearGradient radialGradient stop`);

const ART_ATTRIBUTES = words(`
  xmlns xmlns:xlink viewBox width height preserveAspectRatio data-style data-text
  x y dx dy x1 y1 x2 y2 cx cy r rx ry fx fy d points offset transform gradientTransform
  gradientUnits spreadMethod startOffset
  fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linejoin stroke-linecap
  stroke-dasharray stroke-miterlimit stop-color stop-opacity opacity paint-order
  font-family font-size font-weight font-style letter-spacing text-anchor dominant-baseline
  textLength lengthAdjust`);

/** Whether art may hold this SVG element. */
export const admittedArtElement = (tag: string) => ART_ELEMENTS.has(tag);

/** An art attribute's value as it is admitted, or null. What it names must
 *  be inside the art: `#id`, `url(#id)`. */
export function admittedArtAttribute(
  name: string,
  value: string,
  vocabulary: RichTextVocabulary,
): string | null {
  if (name === "style") return style(value, vocabulary) || null;
  if (name === "class") return plainClasses(value) || null;
  if (name === "id") return /^[\w.:-]{1,128}$/u.test(value) ? value : null;
  if (name === "href" || name === "xlink:href") return /^#[\w.:-]+$/u.test(value) ? value : null;
  if (!ART_ATTRIBUTES.has(name)) return null;
  // The words themselves, kept to be edited again, may say anything.
  if (name === "data-text") return value;
  return /url|image|\\|\/\*/iu.test(value.replace(/^\s*url\(#[\w.:-]+\)\s*$/u, "")) &&
    !name.startsWith("xmlns")
    ? null
    : value;
}
