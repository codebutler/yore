// What makes one page of another, as edits of the places that differ: the
// editor then leaves everything else as it is, the caret and a word that is
// being composed too. Which way there is taken decides only how much is
// touched; the edits always make exactly the page they are for.

import {
  type RichTextEdit,
  type RichTextTreeNode,
  richOuterHtml,
} from "../../sdk/gui/rich-text-codec.ts";
import { wordSplices } from "../../sdk/net/yorelink/collab.ts";
import { isBlockTag } from "./share-sequence.ts";

type Tree = RichTextTreeNode;
type Attributes = Readonly<Record<string, string>>;

/** Attributes are written in their order, so that counts too. */
function sameAttributes(a: Attributes = {}, b: Attributes = {}): boolean {
  if (a === b) return true;
  const others = Object.entries(b);
  const all = Object.entries(a);
  return (
    all.length === others.length &&
    all.every(([name, value], index) => {
      const other = others[index];
      return other?.[0] === name && other[1] === value;
    })
  );
}

/** Whether edits in `a` can make `b` of it. */
function isAlike(a: Tree, b: Tree): boolean {
  return (
    a.nodeType === b.nodeType &&
    a.tagName === b.tagName &&
    a.namespace === b.namespace &&
    (a.nodeType === 3 || a.data === b.data) &&
    sameAttributes(a.attributeNamespaces, b.attributeNamespaces) &&
    // Edits do not reach into a template.
    (a.templateContent && b.templateContent
      ? isSame(a.templateContent, b.templateContent)
      : a.templateContent === b.templateContent)
  );
}

function isSame(a: Tree, b: Tree): boolean {
  if (a === b) return true;
  return (
    isAlike(a, b) &&
    a.data === b.data &&
    sameAttributes(a.attributes, b.attributes) &&
    a.childNodes.length === b.childNodes.length &&
    a.childNodes.every((child, index) => {
      const other = b.childNodes[index];
      return !!other && isSame(child, other);
    })
  );
}

/** Of a node's children, those from `from` to `to` become the new ones from
 *  `newFrom` to `newTo`: edited where they are, one for one, or put there. */
interface Change {
  readonly from: number;
  readonly to: number;
  readonly newFrom: number;
  readonly newTo: number;
  readonly isEdited: boolean;
}

/** The edits that make `after` of `before`, each in the page that those before
 *  it have made. */
export function editsBetween(before: Tree, after: Tree): RichTextEdit[] {
  const edits: RichTextEdit[] = [];
  const visit = (old: Tree, now: Tree, path: readonly number[]): void => {
    if (old === now) return;
    // From the last to the first, so that no place moves before its edit.
    if (old.nodeType === 3) {
      for (const { at, del, ins } of wordSplices(old.data ?? "", now.data ?? "").reverse())
        edits.push({ type: "text", path, from: at, to: at + del, text: ins });
      return;
    }
    if (!sameAttributes(old.attributes, now.attributes))
      edits.push({ type: "attributes", path, attributes: now.attributes });
    for (const change of changesOf(old.childNodes, now.childNodes).reverse()) {
      const { from, to, newFrom, newTo } = change;
      if (!change.isEdited) {
        const children = now.childNodes.slice(newFrom, newTo);
        edits.push({ type: "children", path, from, to, children });
        continue;
      }
      for (let index = to - from - 1; index >= 0; index--) {
        const child = old.childNodes[from + index];
        const next = now.childNodes[newFrom + index];
        if (child && next) visit(child, next, [...path, from + index]);
      }
    }
  };
  visit(before, after, []);
  return edits;
}

function changesOf(old: readonly Tree[], now: readonly Tree[]): Change[] {
  const same = (index: number, newIndex: number) => {
    const [a, b] = [old[index], now[newIndex]];
    return !!a && !!b && isSame(a, b);
  };
  const shorter = Math.min(old.length, now.length);
  let head = 0;
  while (head < shorter && same(head, head)) head++;
  let tail = 0;
  while (tail < shorter - head && same(old.length - 1 - tail, now.length - 1 - tail)) tail++;
  const gap = { from: head, to: old.length - tail, newFrom: head, newTo: now.length - tail };
  if (gap.from === gap.to && gap.newFrom === gap.newTo) return [];
  const isBlocks = [...old.slice(gap.from, gap.to), ...now.slice(gap.newFrom, gap.newTo)].every(
    (node) => node.nodeType === 1 && isBlockTag(node.tagName ?? ""),
  );
  // In a line, words that moved into another element stay together only when
  // all of it is put there at once.
  if (!isBlocks) return [{ ...gap, isEdited: areAlike(old, now, gap) }];
  return betweenSame(old, now, gap).flatMap((part) => pairs(old, now, part));
}

type Gap = Omit<Change, "isEdited">;

function areAlike(old: readonly Tree[], now: readonly Tree[], gap: Gap): boolean {
  if (gap.to - gap.from !== gap.newTo - gap.newFrom) return false;
  return old.slice(gap.from, gap.to).every((node, index) => {
    const other = now[gap.newFrom + index];
    return !!other && isAlike(node, other);
  });
}

/** What is left of `gap` between the blocks that are in both, each once. */
function betweenSame(old: readonly Tree[], now: readonly Tree[], gap: Gap): Gap[] {
  const places = new Map<string, number>();
  const note = (html: string, index: number) => places.set(html, places.has(html) ? -1 : index);
  old.slice(gap.from, gap.to).forEach((node, index) => {
    note(richOuterHtml(node), gap.from + index);
  });
  const news = new Map<string, number>();
  now.slice(gap.newFrom, gap.newTo).forEach((node, index) => {
    const html = richOuterHtml(node);
    if (places.has(html)) news.set(html, news.has(html) ? -1 : gap.newFrom + index);
  });
  const found = [...news].flatMap(([html, newAt]) => {
    const at = places.get(html) ?? -1;
    return at < 0 || newAt < 0 ? [] : [{ at, newAt }];
  });
  const gaps: Gap[] = [];
  let { from, newFrom } = gap;
  for (const { at, newAt } of longestInOrder(found)) {
    gaps.push({ from, to: at, newFrom, newTo: newAt });
    // Their HTML is the same, the text in them may be cut otherwise.
    gaps.push({ from: at, to: at + 1, newFrom: newAt, newTo: newAt + 1 });
    [from, newFrom] = [at + 1, newAt + 1];
  }
  gaps.push({ from, to: gap.to, newFrom, newTo: gap.newTo });
  return gaps.filter((one) => one.to > one.from || one.newTo > one.newFrom);
}

interface Match {
  readonly at: number;
  readonly newAt: number;
}
/** As many of `matches`, which go up in `newAt`, as go up in `at` too. */
function longestInOrder(matches: readonly Match[]): Match[] {
  /** The lowest end of a row of each length, and what is before each match. */
  const ends: Match[] = [];
  const before = new Map<Match, Match | undefined>();
  for (const match of matches) {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((ends[middle]?.at ?? Infinity) < match.at) low = middle + 1;
      else high = middle;
    }
    before.set(match, ends[low - 1]);
    ends[low] = match;
  }
  const row: Match[] = [];
  for (let match = ends.at(-1); match; match = before.get(match)) row.push(match);
  return row.reverse();
}

/** So many pairs of blocks are compared at most. */
const MOST_COMPARED = 10_000;

/** Which of the changed blocks became which, by the text they have in common. */
function pairs(old: readonly Tree[], now: readonly Tree[], gap: Gap): Change[] {
  const { from, to, newFrom, newTo } = gap;
  const height = to - from;
  const width = newTo - newFrom;
  if (!height || !width) return [{ ...gap, isEdited: false }];
  if (height * width > MOST_COMPARED) return [{ ...gap, isEdited: areAlike(old, now, gap) }];
  const likeness = (row: number, column: number): number => {
    const [a, b] = [old[from + row], now[newFrom + column]];
    return a && b && isAlike(a, b) ? likenessOf(textOf(a), textOf(b)) : 0;
  };
  // The best that can be had of the blocks from here on.
  const best = Array.from({ length: height + 1 }, () => new Float64Array(width + 1));
  const bestAt = (row: number, column: number): number => best[row]?.[column] ?? 0;
  for (let row = height - 1; row >= 0; row--)
    for (let column = width - 1; column >= 0; column--) {
      const like = likeness(row, column);
      const line = best[row];
      if (line)
        line[column] = Math.max(
          bestAt(row + 1, column),
          bestAt(row, column + 1),
          like && like + bestAt(row + 1, column + 1),
        );
    }
  const changes: Change[] = [];
  let [row, column] = [0, 0];
  let [start, newStart] = [0, 0];
  const put = () => {
    if (row > start || column > newStart)
      changes.push({
        from: from + start,
        to: from + row,
        newFrom: newFrom + newStart,
        newTo: newFrom + column,
        isEdited: false,
      });
  };
  while (row < height && column < width) {
    const here = bestAt(row, column);
    if (here === bestAt(row + 1, column)) row++;
    else if (here === bestAt(row, column + 1)) column++;
    else {
      put();
      const [at, newAt] = [from + row++, newFrom + column++];
      changes.push({ from: at, to: at + 1, newFrom: newAt, newTo: newAt + 1, isEdited: true });
      [start, newStart] = [row, column];
    }
  }
  [row, column] = [height, width];
  put();
  return changes;
}

const texts = new WeakMap<Tree, string>();
function textOf(node: Tree): string {
  if (node.nodeType === 3) return node.data ?? "";
  let text = texts.get(node);
  if (text === undefined) {
    text = node.childNodes.map(textOf).join("");
    texts.set(node, text);
  }
  return text;
}

/** How much two texts have in common at their ends: from a little, for two that
 *  have nothing, to more than one. */
function likenessOf(a: string, b: string): number {
  const shorter = Math.min(a.length, b.length);
  let head = 0;
  while (head < shorter && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < shorter - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return 0.1 + (head + tail) / Math.max(a.length, b.length, 1);
}
