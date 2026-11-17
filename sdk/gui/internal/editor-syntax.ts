import {
  jsonParser,
  htmlParser,
  markdownParser,
  javascriptParser,
  cssParser,
  configureNesting,
  parseMixed,
  highlightTree,
  tagHighlighter,
  tags,
  TreeFragment,
} from "../../../vendor/editor-language/editor-language.mjs";
import type { CodeEditorLanguage } from "../../platform/renderer/code-editor-contract.ts";
import type { TextRangeState, TextRangeFormat } from "../../platform/renderer/types.ts";
import type { EditorCommentKind, EditorCommentRegion } from "./editor-comments.ts";

export interface EditorSyntaxSnapshot {
  readonly nodes: readonly EditorSyntaxNode[];
  readonly ranges: readonly TextRangeState[];
  readonly literals: readonly { readonly start: number; readonly end: number }[];
  readonly comments: readonly EditorCommentRegion[];
}

interface EditorSyntaxNode {
  readonly tagEdge?: -1 | 1;
  readonly from: number;
  readonly to: number;
  readonly parent: number;
  readonly children: readonly number[];
}

const typescript = javascriptParser.configure({ dialect: "ts" });
const html = htmlParser.configure({
  wrap: configureNesting([
    { tag: "script", parser: javascriptParser },
    { tag: "style", parser: cssParser },
  ]),
});
const markdown = markdownParser.configure({
  wrap: parseMixed((node) =>
    ["HTMLBlock", "HTMLTag", "CommentBlock"].includes(node.name) ? { parser: html } : null,
  ),
});
const highlighter = tagHighlighter([
  { tag: tags.keyword, class: "keyword" },
  { tag: tags.typeName, class: "type" },
  { tag: tags.string, class: "string" },
  { tag: tags.number, class: "number" },
  { tag: tags.comment, class: "comment" },
  { tag: tags.heading, class: "heading" },
  { tag: tags.strong, class: "strong" },
  { tag: tags.emphasis, class: "emphasis" },
  { tag: tags.monospace, class: "monospace" },
  { tag: [tags.link, tags.url], class: "link" },
  { tag: [tags.processingInstruction, tags.angleBracket], class: "punctuation" },
  { tag: [tags.tagName, tags.standard(tags.tagName)], class: "keyword" },
  { tag: [tags.attributeName, tags.propertyName, tags.className], class: "name" },
  { tag: tags.attributeValue, class: "string" },
]);
const formats: Record<string, TextRangeFormat> = {
  keyword: { foreground: { token: "accent", opacity: 1 } },
  type: { foreground: { token: "danger", opacity: 1 } },
  string: { foreground: { token: "share", opacity: 1 } },
  number: { foreground: { token: "warning", opacity: 1 } },
  comment: { opacity: 0.5, italic: true },
  heading: { foreground: { token: "accent", opacity: 1 }, weight: "bold" },
  strong: { weight: "bold" },
  emphasis: { italic: true },
  monospace: { opacity: 0.75 },
  link: { foreground: { token: "accent", opacity: 1 }, underline: true },
  punctuation: { opacity: 0.45 },
  name: { opacity: 0.7 },
};

function wren(text: string, base = 0): TextRangeState[] {
  // Same lexical categories as the browser's existing Wren stream language;
  // scan the document so multiline comments/strings keep their state.
  const tokens =
    /(<\?(?:wren\b|=)?|\?>)|(\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$))|("(?:\\[\s\S]|[^"\\])*(?:"|\\?$))|(\b\d+(?:\.\d+)?\b)|([A-Za-z_]\w*)|([\r\n(){},=|])/g;
  const keywords = new Set(
    "var if else for while return class static foreign construct import as is in this super break continue true false null".split(
      " ",
    ),
  );
  const ranges: TextRangeState[] = [];
  let type = false,
    depth = 0;
  for (const match of text.matchAll(tokens)) {
    const word = match[0];
    let format = match[1]
      ? formats.heading
      : match[2]
        ? formats.comment
        : match[3]
          ? formats.string
          : match[4]
            ? formats.number
            : null;
    if (match[5]) {
      const lineStart = text.lastIndexOf("\n", match.index - 1) + 1;
      const prefix = text.slice(lineStart, match.index);
      const suffix = text.slice(match.index + word.length);
      if (
        keywords.has(word) ||
        (word === "or" && type) ||
        (word === "record" && /^\s*$/.test(prefix) && /^\s+[A-Za-z_]/.test(suffix)) ||
        (word === "of" && /\(\s*$/.test(prefix) && /^\s+[A-Za-z_]/.test(suffix))
      )
        format = formats.keyword;
      if (word === "as") {
        type = true;
        depth = 0;
      } else if (word === "in") type = false;
    } else if (match[6]) {
      if (word === "\r" || word === "\n") {
        type = false;
        depth = 0;
      } else if (type) {
        if (word === "(") depth++;
        else if (word === ")") {
          if (depth === 0) type = false;
          else depth--;
        } else if ((word === "," && depth === 0) || "{=|".includes(word)) type = false;
      }
    } else if (/[\r\n]/.test(word)) {
      type = false;
      depth = 0;
    }
    if (format)
      ranges.push({ start: base + match.index, end: base + match.index + word.length, format });
  }
  return ranges;
}

export function editorLiteralAt(
  text: string,
  literals: readonly { readonly start: number; readonly end: number }[],
  offset: number,
): boolean {
  return literals.some((range) => {
    if (range.start >= offset || range.end < offset) return false;
    if (offset < range.end) return true;
    const token = text.slice(range.start, range.end);
    if (token.startsWith("//")) return !/[\r\n]$/.test(token);
    if (token.startsWith("/*")) return !token.endsWith("*/");
    if (token.startsWith("<!--")) return !token.endsWith("-->");
    const quote = token.charAt(0);
    if (!"\"'`".includes(quote)) return false;
    if (token.length === 1 || token.at(-1) !== quote) return true;
    let escapes = 0;
    for (let i = token.length - 2; i >= 0 && token[i] === "\\"; i--) escapes++;
    return escapes % 2 === 1;
  });
}

export function wrenLiteralAt(text: string, offset: number): boolean {
  return editorLiteralAt(
    text,
    wren(text).filter(
      (range) => range.format === formats.comment || range.format === formats.string,
    ),
    offset,
  );
}

/** Incremental syntax projection. The committed source is never modified;
 * these ranges are equally consumable by DOM and Skia presentation. */
export class EditorSyntax {
  #language: CodeEditorLanguage = null;
  #text = "";
  #tree: ReturnType<typeof jsonParser.parse> | null = null;
  #ranges: readonly TextRangeState[] = [];
  #literals: { start: number; end: number }[] = [];
  #comments: readonly EditorCommentRegion[] = [];
  #nodes: readonly EditorSyntaxNode[] = [];

  #nodeAt(index: number): EditorSyntaxNode {
    const node = this.#nodes[index];
    if (!node) throw new RangeError(`Editor syntax node ${String(index)} is missing`);
    return node;
  }

  snapshot(text: string, language: CodeEditorLanguage): EditorSyntaxSnapshot {
    const ranges = this.ranges(text, language);
    return { ranges, literals: this.#literals, comments: this.#comments, nodes: this.#nodes };
  }

  accept(text: string, language: CodeEditorLanguage, snapshot: EditorSyntaxSnapshot): void {
    this.#text = text;
    this.#language = language;
    this.#tree = null;
    this.#ranges = snapshot.ranges;
    this.#literals = [...snapshot.literals];
    this.#comments = snapshot.comments;
    this.#nodes = snapshot.nodes;
  }

  move(text: string, language: CodeEditorLanguage, offset: number, direction: -1 | 1): number {
    this.ranges(text, language);
    if (!this.#nodes.length) return direction < 0 ? 0 : text.length;
    let current = 0;
    // Resolve the innermost node strictly containing the caret. At an edge,
    // navigation starts in the parent so it can enter the adjacent construct.
    for (;;) {
      const children = this.#nodeAt(current).children;
      let low = 0,
        high = children.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        const child = children[middle];
        if (child === undefined) throw new RangeError("Editor syntax child is missing");
        if (this.#nodeAt(child).to <= offset) low = middle + 1;
        else high = middle;
      }
      const child = children[low];
      if (child === undefined || this.#nodeAt(child).from >= offset) break;
      current = child;
    }
    // Traverse toward the nearest meaningful child, skipping separator tokens.
    for (;;) {
      const children = this.#nodeAt(current).children;
      let low = 0,
        high = children.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        const childIndex = children[middle];
        if (childIndex === undefined) throw new RangeError("Editor syntax child is missing");
        const child = this.#nodeAt(childIndex);
        if (direction > 0 ? child.to <= offset : child.from < offset) low = middle + 1;
        else high = middle;
      }
      let index = direction > 0 ? low : low - 1;
      let next: number | undefined;
      while (index >= 0 && index < children.length) {
        const candidate = children[index];
        if (candidate === undefined) throw new RangeError("Editor syntax candidate is missing");
        const node = this.#nodeAt(candidate);
        if (
          node.children.length ||
          node.to - node.from > 2 ||
          /[^\s,.;:]/.test(text.slice(node.from, node.to))
        ) {
          next = candidate;
          break;
        }
        index += direction;
      }
      if (next === undefined) break;
      current = next;
    }
    const node = this.#nodeAt(current);
    if (node.tagEdge === -direction && node.parent >= 0) {
      const siblings = this.#nodeAt(this.#nodeAt(current).parent).children;
      const mate = siblings.find((index) => this.#nodeAt(index).tagEdge === direction);
      if (mate !== undefined)
        return direction > 0 ? this.#nodeAt(mate).to : this.#nodeAt(mate).from;
    }
    const token = node.to - node.from === 1 ? text.charAt(node.from) : "";
    if (token.length === 1 && (direction > 0 ? "([{".includes(token) : ")]}".includes(token))) {
      const pair = this.brackets(text, language, node.from);
      const match = pair[1];
      if (pair.length === 2 && match && pair.every((bracket) => bracket.matched))
        return direction > 0 ? match.offset + 1 : match.offset;
    }
    return direction > 0 ? node.to : node.from;
  }

  parentSelection(text: string, language: CodeEditorLanguage, anchor: number, focus: number) {
    this.ranges(text, language);
    if (!this.#nodes.length) return null;
    const from = Math.min(anchor, focus),
      to = Math.max(anchor, focus);
    const resolve = (side: -1 | 1) => {
      let current = 0;
      for (;;) {
        const children = this.#nodeAt(current).children;
        let low = 0,
          high = children.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          const childIndex = children[middle];
          if (childIndex === undefined) throw new RangeError("Editor syntax child is missing");
          const child = this.#nodeAt(childIndex);
          if (side === 1 ? child.to <= from : child.to < from) low = middle + 1;
          else high = middle;
        }
        const next = children[low];
        if (next === undefined) return current;
        const node = this.#nodeAt(next);
        if (side === 1 ? node.from > from : node.from >= from) return current;
        current = next;
      }
    };
    let current = resolve(1);
    if (from === to) {
      const before = resolve(-1),
        left = this.#nodeAt(before),
        right = this.#nodeAt(current);
      if (left.from >= right.from && left.to <= right.to) current = before;
    }
    while (current >= 0) {
      const node = this.#nodeAt(current);
      if (
        node.parent >= 0 &&
        node.from <= from &&
        node.to >= to &&
        (node.from < from || node.to > to)
      )
        return { anchor: node.to, focus: node.from };
      current = node.parent;
    }
    return null;
  }

  commentAt(text: string, language: CodeEditorLanguage, offset: number): EditorCommentKind | null {
    this.ranges(text, language);
    let kind: EditorCommentKind | null =
      language === "wren"
        ? "slash"
        : language === "html" || language === "markdown"
          ? "html"
          : null;
    for (const region of this.#comments)
      if (region.start <= offset && (offset < region.end || region.end === text.length))
        kind = region.kind;
    return kind;
  }

  literalAt(text: string, language: CodeEditorLanguage, offset: number): boolean {
    this.ranges(text, language);
    return editorLiteralAt(text, this.#literals, offset);
  }

  /** Matching is bounded like the previous editor's 10,000-character scan.
   * Exhausting the scan is unknown, not a mismatched-bracket diagnostic. */
  brackets(
    text: string,
    language: CodeEditorLanguage,
    offset: number,
    navigation = false,
  ): readonly { offset: number; matched: boolean }[] {
    this.ranges(text, language);
    const literal = (at: number) => {
      let low = 0,
        high = this.#literals.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        const range = this.#literals[middle];
        if (range && range.start <= at) low = middle + 1;
        else high = middle;
      }
      const range = this.#literals[low - 1];
      return range && at < range.end;
    };
    const charAt = (index: number) => text.charAt(index);
    const isBracket = (index: number) => "()[]{}".includes(charAt(index)) && charAt(index) !== "";
    const candidates = navigation
      ? [
          ")]}".includes(charAt(offset - 1)) && charAt(offset - 1) !== "" ? offset - 1 : -1,
          "([{".includes(charAt(offset)) && charAt(offset) !== "" ? offset : -1,
          "([{".includes(charAt(offset - 1)) && charAt(offset - 1) !== "" ? offset - 1 : -1,
          ")]}".includes(charAt(offset)) && charAt(offset) !== "" ? offset : -1,
        ]
      : [offset, offset - 1];
    const from = candidates.find(
      (at) => at >= 0 && at < text.length && isBracket(at) && !literal(at),
    );
    if (from === undefined) return [];
    const opening = "([{",
      closing = ")]}",
      first = charAt(from);
    if (!first) return [];
    const direction = opening.includes(first) ? 1 : -1;
    const starts = direction === 1 ? opening : closing;
    const ends = direction === 1 ? closing : opening;
    const stack = [first];
    let at = from + direction,
      scanned = 0;
    for (; at >= 0 && at < text.length && scanned < 10_000; at += direction, scanned++) {
      const character = charAt(at);
      if (!isBracket(at) || literal(at)) continue;
      if (starts.includes(character)) stack.push(character);
      else {
        const previous = stack.pop();
        if (previous === undefined) throw new Error("Bracket stack became empty before its match");
        const matched = starts.indexOf(previous) === ends.indexOf(character);
        if (!matched || !stack.length)
          return [
            { offset: from, matched },
            { offset: at, matched },
          ];
      }
    }
    return at < 0 || at >= text.length ? [{ offset: from, matched: false }] : [];
  }

  ranges(text: string, language: CodeEditorLanguage): readonly TextRangeState[] {
    if (text === this.#text && language === this.#language) return this.#ranges;
    const parser =
      language === "typescript"
        ? typescript
        : language === "json"
          ? jsonParser
          : language === "html"
            ? html
            : language === "markdown"
              ? markdown
              : null;
    let fragments: readonly TreeFragment[] = [];
    if (this.#tree && this.#language === language) {
      let start = 0,
        oldEnd = this.#text.length,
        newEnd = text.length;
      while (start < oldEnd && start < newEnd && this.#text[start] === text[start]) start++;
      while (oldEnd > start && newEnd > start && this.#text[oldEnd - 1] === text[newEnd - 1]) {
        oldEnd--;
        newEnd--;
      }
      fragments = TreeFragment.applyChanges(TreeFragment.addTree(this.#tree), [
        { fromA: start, toA: oldEnd, fromB: start, toB: newEnd },
      ]);
    }
    this.#tree = parser?.parse(text, fragments) ?? null;
    const comments: EditorCommentRegion[] = [];
    const nodes: {
      from: number;
      to: number;
      parent: number;
      children: number[];
      tagEdge?: -1 | 1;
    }[] = [];
    const parents: number[] = [];
    this.#tree?.iterate({
      enter(node) {
        const parent = parents.at(-1) ?? -1;
        const index = nodes.length;
        const tagEdge =
          node.name === "StartTag" || node.name === "StartCloseTag"
            ? -1
            : node.name === "EndTag" || node.name === "SelfClosingEndTag"
              ? 1
              : undefined;
        nodes.push({
          from: node.from,
          to: node.to,
          parent,
          children: [],
          ...(tagEdge ? { tagEdge } : {}),
        });
        if (parent >= 0) {
          const parentNode = nodes[parent];
          if (!parentNode)
            throw new RangeError(`Editor syntax parent ${String(parent)} is missing`);
          parentNode.children.push(index);
        }
        parents.push(index);
        const kind =
          node.name === "Script"
            ? "slash"
            : node.name === "StyleSheet"
              ? "block"
              : ["ProcessingInst", "ProcessingInstruction", "ProcessingInstructionBlock"].includes(
                    node.name,
                  )
                ? "slash"
                : null;
        if (kind) comments.push({ start: node.from, end: node.to, kind });
      },
      leave() {
        parents.pop();
      },
    });
    this.#comments = comments;
    this.#nodes = nodes;
    const ranges: TextRangeState[] = language === "wren" ? wren(text) : [];
    if (language === "wren") {
      // The existing stream language exposes classified tokens as flat syntax
      // nodes. Unclassified identifiers and punctuation remain gaps between them.
      nodes.push({ from: 0, to: text.length, parent: -1, children: [] });
      const root = nodes[0];
      if (!root) throw new Error("Wren syntax root is missing");
      for (const range of ranges) {
        root.children.push(nodes.length);
        nodes.push({ from: range.start, to: range.end, parent: 0, children: [] });
      }
    }
    this.#literals = ranges.filter(
      (range) => range.format === formats.comment || range.format === formats.string,
    );
    if (this.#tree)
      highlightTree(this.#tree, highlighter, (start, end, kinds) => {
        if (kinds.split(" ").some((kind) => kind === "comment" || kind === "string"))
          this.#literals.push({ start, end });
        ranges.push({
          start,
          end,
          format: kinds.split(" ").reduce<TextRangeFormat>((combined, kind) => {
            const format = formats[kind];
            return format === undefined ? combined : { ...combined, ...format };
          }, {}),
        });
      });
    if (language === "html" || language === "markdown") {
      const islands: { start: number; end: number }[] = [];
      this.#tree?.iterate({
        enter(node) {
          if (
            ["ProcessingInst", "ProcessingInstruction", "ProcessingInstructionBlock"].includes(
              node.name,
            )
          )
            islands.push({ start: node.from, end: node.to });
        },
      });
      for (const island of islands) {
        for (let i = ranges.length - 1; i >= 0; i--) {
          const range = ranges[i];
          if (range && range.start < island.end && range.end > island.start) ranges.splice(i, 1);
        }
        const embedded = wren(text.slice(island.start, island.end), island.start);
        this.#literals = this.#literals.filter(
          (range) => range.end <= island.start || range.start >= island.end,
        );
        this.#literals.push(
          ...embedded.filter(
            (range) => range.format === formats.comment || range.format === formats.string,
          ),
        );
        ranges.push(...embedded);
      }
      ranges.sort((a, b) => a.start - b.start || a.end - b.end);
    }
    this.#literals.sort((a, b) => a.start - b.start || a.end - b.end);
    this.#text = text;
    this.#language = language;
    return (this.#ranges = ranges);
  }
}
