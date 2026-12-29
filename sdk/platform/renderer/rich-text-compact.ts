import { isRichEmbed } from "./rich-text-embeds.ts";
import type { RichTextTreeNode, RichTextTreePoint } from "./rich-text-contract.ts";
import { richTextColorAttribute } from "./rich-text-color-value.ts";
import { parseRichStyle } from "./rich-text-style.ts";

/** What a SPAN says of the look of its text, by property. */
type Look = ReadonlyMap<string, string>;

const HTML = "http://www.w3.org/1999/xhtml";
/** They set the height of a line, also where no letter of their own is on it. */
const METRICS = ["font-family", "font-size", "line-height"];
const COLORS = ["color", richTextColorAttribute];
const LOOKS = new Set(["font-weight", "font-style", ...METRICS, "color"]);
/** Values that depend on the element around, so that they mean something else
 * inside another span of the same kind, or without it. */
const RELATIVE =
  /^(?:inherit|initial|unset|revert|revert-layer|bolder|lighter|larger|smaller)$|\bcurrentcolor\b|%|\d(?:em|ex|ch|cap|ic|lh)\b/i;
const NO_LOOK: Look = new Map();
/** Marks that change nothing a look says. */
const PLAIN_MARKS = new Set(["U", "S", "STRIKE"]);

/** The look a style says, null where it says something else too. */
function styleLook(style: string): Look | null {
  const look = new Map<string, string>();
  for (const { property, value, important, validity } of parseRichStyle(style)) {
    const isLook = LOOKS.has(property) && !look.has(property) && !important;
    if (!isLook || validity !== "valid" || RELATIVE.test(value)) return null;
    look.set(property, value);
  }
  return look;
}

/** The look of a SPAN that says nothing else, null for any other: one with a
 * direction, a class or a title, or a style that is not only a look. `styles`
 * keeps what was read: a document has many spans and few styles. */
function lookOf(
  node: Pick<RichTextTreeNode, "tagName" | "namespace" | "attributes">,
  styles: Map<string, Look | null>,
): Look | null {
  if (node.namespace !== HTML || node.tagName !== "SPAN") return null;
  const { style, [richTextColorAttribute]: color, ...rest } = node.attributes;
  if (Object.keys(rest).length) return null;
  let look = style === undefined ? NO_LOOK : styles.get(style);
  if (look === undefined && style !== undefined) styles.set(style, (look = styleLook(style)));
  if (!look || color === undefined) return look ?? null;
  if (color.includes('"inherit"')) return null;
  return new Map(look).set(richTextColorAttribute, color);
}

/** `inner` inside `outer`: what the inner one says wins. */
function together(outer: Look, inner: Look): Look {
  const both = new Map(outer);
  // Either way of saying a colour replaces both.
  if (COLORS.some((name) => inner.has(name))) for (const name of COLORS) both.delete(name);
  for (const [name, value] of inner) both.set(name, value);
  return both;
}

const sameLook = (a: Look, b: Look): boolean =>
  a.size === b.size && [...a].every(([name, value]) => b.get(name) === value);

/** The look known to be in effect inside `node`, where `around` is around it. */
function lookInside(node: RichTextTreeNode, around: Look, styles: Map<string, Look | null>): Look {
  if (PLAIN_MARKS.has(node.tagName ?? "") && !Object.keys(node.attributes).length) return around;
  const own = lookOf(node, styles);
  return own ? together(around, own) : NO_LOOK;
}

/** Whether a SPAN with `attributes` at `point` would change nothing, because the
 * text there has that look already. */
export function richLookInEffect(
  root: RichTextTreeNode,
  point: RichTextTreePoint,
  attributes: Readonly<Record<string, string>>,
): boolean {
  const styles = new Map<string, Look | null>();
  let around = NO_LOOK;
  let node: RichTextTreeNode | undefined = root;
  for (const index of point.path) {
    node = node.childNodes[index];
    if (!node) return false;
    if (node.nodeType !== 3) around = lookInside(node, around, styles);
  }
  const look = lookOf({ namespace: HTML, tagName: "SPAN", attributes }, styles);
  return look !== null && sameLook(together(around, look), around);
}

function spanOf(look: Look, childNodes: readonly RichTextTreeNode[]): RichTextTreeNode {
  const style = [...look].flatMap(([name, value]) =>
    name === richTextColorAttribute ? [] : [`${name}: ${value}`],
  );
  const color = look.get(richTextColorAttribute);
  return {
    nodeType: 1,
    tagName: "SPAN",
    namespace: HTML,
    attributes: {
      ...(style.length ? { style: style.join("; ") } : {}),
      ...(color === undefined ? {} : { [richTextColorAttribute]: color }),
    },
    childNodes,
  };
}

function wholeText(nodes: readonly RichTextTreeNode[]): readonly RichTextTreeNode[] {
  const whole: RichTextTreeNode[] = [];
  let run: RichTextTreeNode[] = [];
  const endRun = () => {
    const data = run.map((text) => text.data ?? "").join("");
    if (run[0] && data) whole.push({ ...run[0], data });
    run = [];
  };
  for (const node of nodes) {
    if (node.nodeType === 3) run.push(node);
    else {
      endRun();
      whole.push(node);
    }
  }
  endRun();
  return whole;
}

/** The same document, and the same HTML, with each run of text in one node. */
export function wholeRichText(node: RichTextTreeNode): RichTextTreeNode {
  if (isRichEmbed(node)) return node;
  return {
    ...node,
    childNodes: wholeText(node.childNodes.map(wholeRichText)),
    ...(node.templateContent ? { templateContent: wholeRichText(node.templateContent) } : {}),
  };
}

/** The same document in fewer nodes and levels, as it is written: each run of
 * text is one node, and a SPAN that changes nothing goes. The editor may hold
 * text in several nodes; an earlier one held every typed letter in its own, and
 * put each letter typed with a look switched on into a SPAN inside the last
 * one's, which soon was more, or deeper, than the format takes.
 *
 * A SPAN inside another is taken out of it, with both looks, where the two set
 * the same line. One that says more than a look (a direction, a class) stays as
 * it is, and so does everything that is no SPAN. */
export function compactRichTree(root: RichTextTreeNode): RichTextTreeNode {
  const styles = new Map<string, Look | null>();
  const fold = (node: RichTextTreeNode, around: Look): readonly RichTextTreeNode[] => {
    if (node.nodeType !== 1 && node.nodeType !== 11) return [node];
    if (isRichEmbed(node)) return [node];
    const own = lookOf(node, styles);
    const inside = lookInside(node, around, styles);
    const children = wholeText(node.childNodes.flatMap((child) => fold(child, inside)));
    if (own && (children.length || !own.size) && sameLook(inside, around)) return children;
    if (!own)
      return [
        {
          ...node,
          childNodes: children,
          ...(node.templateContent
            ? { templateContent: fold(node.templateContent, NO_LOOK)[0] ?? node.templateContent }
            : {}),
        },
      ];
    const parts: RichTextTreeNode[] = [];
    let run: RichTextTreeNode[] = [];
    const endRun = () => {
      if (run.length) parts.push({ ...node, childNodes: wholeText(run) });
      run = [];
    };
    for (const child of children) {
      const look = child.childNodes.length ? lookOf(child, styles) : null;
      const next = look && together(inside, look);
      if (!look || !next || METRICS.some((name) => next.get(name) !== inside.get(name))) {
        run.push(child);
        continue;
      }
      // A SPAN taken out of the last one may say what this one does.
      if (sameLook(next, inside)) run.push(...child.childNodes);
      else {
        endRun();
        parts.push(spanOf(together(own, look), child.childNodes));
      }
    }
    endRun();
    return parts.length ? parts : [{ ...node, childNodes: [] }];
  };
  return fold(root, NO_LOOK)[0] ?? root;
}
