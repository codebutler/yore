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
import { richTextColorAttribute } from "./rich-text-color-value.ts";
import {
  decodeIdentifier,
  encodeIdentifier,
  generate,
  parse,
  walk,
  type CssNode,
} from "../../../vendor/css-parser/css-parser.mjs";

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
  table-layout cursor user-select opacity text-shadow
  columns column-count column-width column-gap column-fill column-span
  column-rule column-rule-color column-rule-style column-rule-width`);

/** The functions a value may use: colours and sums, never one that names an
 *  address. */
const STYLE_FUNCTIONS = words(`
  rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark var calc min max clamp`);

/** A part of a parsed value, or a declaration, as the CSS parser gives it. */
interface CssPart extends CssNode {
  property?: string;
  name?: string;
  unit?: string;
  value?: CssPart | string;
  important?: boolean | string;
}

/** A name as CSS reads it when it is a plain one (letters of any script,
 *  digits, hyphens), or null: an escape may spell anything. */
function plainName(written: string): string | null {
  const name = decodeIdentifier(written);
  return /^-{0,2}[\p{L}_][\p{L}\p{N}_-]*$/u.test(name) ? name : null;
}

/** Whether a parsed value is made of admitted parts only: names, numbers,
 *  colours, strings of one line, and the functions on the list. Anything the
 *  parser could not read, and every kind of part not named here, is not. */
function plainValue(value: CssNode, functions: ReadonlySet<string>): boolean {
  let refused = 0;
  let parts = 0;
  walk(value, (node) => {
    const part = node as CssPart;
    const text = typeof part.value === "string" ? part.value : "";
    parts++;
    switch (part.type) {
      case "Value":
        break;
      case "Identifier":
      case "Function": {
        const name = plainName(part.name ?? "");
        if (name === null || (part.type === "Function" && !functions.has(name.toLowerCase())))
          refused++;
        else part.name = encodeIdentifier(name);
        break;
      }
      case "Number":
      case "Percentage":
      case "Dimension":
        if (!/^[-+]?[\d.]+(?:e[-+]?\d+)?$/iu.test(text)) refused++;
        if (part.type === "Dimension" && !/^[a-z]+$/iu.test(part.unit ?? "")) refused++;
        break;
      case "Hash":
        if (!/^[\da-f]{3,8}$/iu.test(text)) refused++;
        break;
      case "Operator":
        if (!/^\s*[,/+*-]\s*$/u.test(text)) refused++;
        break;
      case "String":
        if (/[\p{Cc}\u2028\u2029\ufffd]/u.test(text)) refused++;
        break;
      default:
        refused++;
    }
  });
  return refused === 0 && parts > 1;
}

/** A style's declarations that are on the list, written out from what was
 *  parsed: never the text as it came, which a browser might read otherwise. */
function admittedStyle(source: string, vocabulary: RichTextVocabulary): string {
  const kept: string[] = [];
  walk(
    parse(source, { context: "declarationList", parseCustomProperty: true }) as CssNode,
    (node) => {
      const { type, property, value, important } = node as CssPart;
      if (type !== "Declaration" || property === undefined || typeof value !== "object") return;
      const decoded = plainName(property);
      if (decoded === null || (important && important !== true)) return;
      const name = decoded.startsWith("--") ? decoded : decoded.toLowerCase();
      if (
        (name.startsWith("--") || vocabulary.properties.has(name) || PLAIN_PROPERTIES.has(name)) &&
        plainValue(value, STYLE_FUNCTIONS)
      )
        kept.push(`${name}:${generate(value)}${important ? "!important" : ""}`);
    },
  );
  return kept.join(";");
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

/** Art attributes by how their value is read. A length, a path or a list of
 *  points is numbers and a few letters; a transform has its functions; the
 *  rest are CSS values, whose paint may be one of the art's own gradients. */
const ART_MEASURES = words(`
  viewBox width height preserveAspectRatio x y dx dy x1 y1 x2 y2 cx cy r rx ry fx fy d points
  offset gradientUnits spreadMethod startOffset textLength lengthAdjust data-style`);
const ART_TRANSFORMS = words("transform gradientTransform");
const ART_PAINT = words(`
  fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linejoin stroke-linecap
  stroke-dasharray stroke-miterlimit stop-color stop-opacity opacity paint-order
  font-family font-size font-weight font-style letter-spacing text-anchor dominant-baseline`);
const ART_NAMESPACES: ReadonlyMap<string, string> = new Map([
  ["xmlns", "http://www.w3.org/2000/svg"],
  ["xmlns:xlink", "http://www.w3.org/1999/xlink"],
]);

/** The namespace of an art attribute that has one. Each belongs to its own
 *  name; every other name has none. */
export const admittedArtNamespace = (name: string): string | undefined =>
  name === "xlink:href"
    ? "http://www.w3.org/1999/xlink"
    : ART_NAMESPACES.has(name)
      ? "http://www.w3.org/2000/xmlns/"
      : undefined;

function admittedPaint(value: string): string | null {
  const own = /^\s*url\(\s*(["']?)(#[\w.:-]+)\1\s*\)\s*$/u.exec(value)?.[2];
  if (own) return `url(${own})`;
  let parsed: CssNode;
  try {
    parsed = parse(value, { context: "value" }) as CssNode;
  } catch {
    return null; // Not a value.
  }
  return plainValue(parsed, STYLE_FUNCTIONS) ? generate(parsed) : null;
}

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
  // The words themselves, kept to be edited again, may say anything.
  if (name === "data-text") return value;
  if (ART_NAMESPACES.has(name)) return ART_NAMESPACES.get(name) === value ? value : null;
  if (ART_MEASURES.has(name)) return /^[\w\s.,%+-]*$/u.test(value) ? value : null;
  if (ART_TRANSFORMS.has(name))
    return /^(?:\s*,?\s*(?:matrix|translate|scale|rotate|skewX|skewY)\s*\([\d\s.,e+-]*\))*\s*$/u.test(
      value,
    )
      ? value
      : null;
  return ART_PAINT.has(name) ? admittedPaint(value) : null;
}
