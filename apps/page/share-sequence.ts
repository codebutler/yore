// A page as one row of letters, the form it is shared in (share-document.ts).
// Each letter carries the inline elements around it as attributes, so that
// bold by one and italic by another meet on the same letters. Every paragraph
// ends in a break, which names the blocks it stands in: Enter is one more
// letter. Pure: a tree in, a sequence out, and back to the same HTML.

import type { RichTextTreeNode, RichTextTreePoint } from "../../sdk/gui/rich-text-codec.ts";
import { wordSplices } from "../../sdk/net/yorelink/collab.ts";

/** They stand for what is no letter. Where a text has one of them itself,
 *  `lines` and `atoms` do not name it. */
export const BREAK = "\ufff9";
export const ATOM = "\ufffc";
const HTML = "http://www.w3.org/1999/xhtml";

/** Named values, each with its place in the order they are written in
 *  (`place|value`), so that of two who add one both are kept. */
export type Parts = Readonly<Record<string, string>>;

/** A block, or an object in a line. It keeps its id while it changes; an object
 *  that is only its element has none. One without a tag is left out. */
export interface PageNode {
  readonly id: string;
  /** Its element, or the JSON of an object that is more than its attributes. */
  readonly tag: string;
  readonly parts: Parts;
}
/** A stretch of letters with one look. */
export interface PageRun {
  readonly from: number;
  readonly to: number;
  readonly look: Parts;
}
export interface PageSequence {
  readonly text: string;
  /** Every letter but the breaks, in order. */
  readonly runs: readonly PageRun[];
  /** The blocks a break stands in, outermost first, by its offset. Two breaks
   *  in one block have the same node. */
  readonly lines: ReadonlyMap<number, readonly PageNode[]>;
  readonly atoms: ReadonlyMap<number, PageNode>;
}
interface Letters {
  readonly text: string;
  readonly lines: ReadonlyMap<number, unknown>;
  readonly atoms: ReadonlyMap<number, unknown>;
}

/** Elements that stand in a line. Any other is a block, and so is one of these
 *  with a block inside. */
const INLINE = new Set(
  `SPAN B STRONG I EM U S STRIKE SUB SUP A FONT SMALL BIG BR IMG WBR INS DEL VAR CITE DFN CODE KBD
   SAMP TT MARK Q ABBR ACRONYM TIME DATA BDI BDO RUBY RB RT RP`.split(/\s+/u),
);

/** Whether an element is a block, whatever stands in it. */
export const isBlockTag = (tag: string): boolean => !INLINE.has(tag);

// ── Places ──

const placeOf = (entry: string): number => {
  const place = Number(entry.slice(0, entry.indexOf("|")));
  return Number.isFinite(place) ? place : 0;
};
const valueOf = (entry: string): string => entry.slice(entry.indexOf("|") + 1);
const entryOf = (place: number, value: string): string => `${String(place)}|${value}`;

interface Placed {
  readonly name: string;
  /** Where it stood, undefined for a new one. */
  readonly was?: number | undefined;
  /** It has to stay there. */
  readonly isFixed?: boolean;
}
interface Place {
  readonly name: string;
  readonly place: number;
}
const byPlace = (a: Place, b: Place): number => a.place - b.place || (a.name < b.name ? -1 : 1);

/** `items` with a place each, in their order. All that can stay where they were
 *  do, so that nothing is said anew of what nobody changed. */
function placed<Item extends Placed>(items: readonly Item[]): (Item & Place)[] {
  const done: (Item & Place)[] = [];
  items.forEach((item, index) => {
    const { name, was, isFixed } = item;
    const last = done.at(-1);
    const isAfter = (place: number) => !last || byPlace(last, { name, place }) < 0;
    let place = was;
    if (place === undefined || (!isFixed && !isAfter(place))) {
      const least = last?.place ?? -Infinity;
      const next = items.slice(index + 1).find((one) => (one.was ?? -Infinity) > least)?.was;
      if (!last) place = next === undefined ? 0 : next - 1;
      else place = next === undefined ? Math.floor(least) + 1 : (least + next) / 2;
      if (!isAfter(place)) place = Math.floor(least) + 1;
    }
    done.push({ ...item, place });
  });
  return done;
}

// ── Attributes ──

const DECLARATION = /(?:[^;"'(]|"[^"]*"|'[^']*'|\([^)]*\))+/gu;
const STYLE = "style.";

/** The declarations of a style by name, null for one that they would not make
 *  again. */
function declarations(style: string): (readonly [string, string])[] | null {
  const found = (style.match(DECLARATION) ?? []).map((text): readonly [string, string] => {
    const colon = text.indexOf(":");
    return [STYLE + text.slice(0, colon), text.slice(colon + 1)];
  });
  const again = found.map(([name, value]) => `${name.slice(STYLE.length)}:${value}`).join(";");
  return again === style && new Set(found.map(([name]) => name)).size === found.length
    ? found
    : null;
}

/** An element's attributes, each property of its style by itself. */
function partsOf(attributes: Readonly<Record<string, string>>, old: Parts = {}): Parts {
  const said = Object.entries(attributes).flatMap(
    ([name, value]) => (name === "style" ? declarations(value) : null) ?? [[name, value] as const],
  );
  const items = said.map(([name, value]) => {
    const was = old[name];
    return { name, value, was: was === undefined ? undefined : placeOf(was) };
  });
  return Object.fromEntries(
    placed(items).map(({ name, place, value }) => [name, entryOf(place, value)]),
  );
}

function attributesOf(parts: Parts): Record<string, string> {
  const attributes = new Map<string, string>();
  const said = Object.entries(parts).map(([name, entry]) => ({
    name,
    place: placeOf(entry),
    value: valueOf(entry),
  }));
  for (const { name, value } of said.sort(byPlace)) {
    const isStyle = name.startsWith(STYLE) || name === "style";
    const text = name.startsWith(STYLE) ? `${name.slice(STYLE.length)}:${value}` : value;
    const before = isStyle ? attributes.get("style") : undefined;
    attributes.set(isStyle ? "style" : name, before ? `${before};${text}` : text);
  }
  return Object.fromEntries(attributes);
}

export function sameParts(a: Parts, b: Parts): boolean {
  if (a === b) return true;
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => a[name] === b[name]);
}

// ── Inline elements as a look ──

/** An inline element in a look: `B`, or `SPAN#2` for one inside another that
 *  says the same things. */
interface Mark extends Place {
  readonly parts: Parts;
}
const tagOf = ({ name }: Mark): string => name.split("#", 1)[0] ?? name;
const keysOf = ({ name, parts }: Pick<Mark, "name" | "parts">): string[] => {
  const said = Object.keys(parts);
  return said.length ? said.map((part) => `${name} ${part}`) : [name];
};
const sameMark = (a: Mark | undefined, b: Mark | undefined): boolean =>
  !!a && !!b && a.name === b.name && a.place === b.place && sameParts(a.parts, b.parts);

/** `B` → its place; `SPAN style.color` → the place of the SPAN, then the part. */
function lookOf(marks: readonly Mark[]): Parts {
  const look: Record<string, string> = {};
  for (const { name, place, parts } of marks) {
    const said = Object.entries(parts);
    if (!said.length) look[name] = entryOf(place, "");
    for (const [part, entry] of said) look[`${name} ${part}`] = entryOf(place, entry);
  }
  return look;
}

const known = new WeakMap<Parts, readonly Mark[]>();
/** The inline elements of a look, outermost first. */
function marksOf(look: Parts): readonly Mark[] {
  let marks = known.get(look);
  if (marks) return marks;
  const found = new Map<string, Place & { readonly parts: Record<string, string> }>();
  for (const [key, entry] of Object.entries(look)) {
    const [name = key, part] = key.split(" ", 2);
    const place = placeOf(entry);
    const id = `${name} ${String(place)}`;
    const mark = found.get(id) ?? { name, place, parts: {} };
    if (part !== undefined) mark.parts[part] = valueOf(entry);
    found.set(id, mark);
  }
  marks = [...found.values()].sort(byPlace);
  known.set(look, marks);
  return marks;
}

// ── From a tree ──

type Tree = RichTextTreeNode;
interface Raw {
  text: string;
  /** With the inline elements around each stretch. */
  readonly runs: { readonly from: number; to: number; readonly chain: readonly Tree[] }[];
  readonly lines: Map<number, readonly Tree[]>;
  readonly atoms: Map<number, Tree>;
  /** The text nodes, by where the letters of each begin. */
  readonly words: Map<Tree, number>;
}

/** More than an element with attributes: art, a comment. */
const isOdd = (node: Tree): boolean =>
  node.nodeType !== 1 ||
  node.namespace !== HTML ||
  node.templateContent !== undefined ||
  Object.keys(node.attributeNamespaces ?? {}).length > 0;

function rawOf(root: Tree): Raw {
  const raw: Raw = { text: "", runs: [], lines: new Map(), atoms: new Map(), words: new Map() };
  const blocks = new Map<Tree, boolean>();
  const isBlock = (node: Tree): boolean => {
    let verdict = blocks.get(node);
    if (verdict === undefined) {
      verdict = !isOdd(node) && (!INLINE.has(node.tagName ?? "") || node.childNodes.some(isBlock));
      blocks.set(node, verdict);
    }
    return verdict;
  };
  const push = (text: string, chain: readonly Tree[]) => {
    const from = raw.text.length;
    raw.text += text;
    const last = raw.runs.at(-1);
    const isSame =
      last?.to === from &&
      last.chain.length === chain.length &&
      last.chain.every((node, index) => node === chain[index]);
    if (isSame) last.to = raw.text.length;
    else raw.runs.push({ from, to: raw.text.length, chain });
  };
  /** Whether it put a letter there. */
  const inline = (node: Tree, chain: readonly Tree[]): boolean => {
    if (node.nodeType === 3) {
      if (node.data) {
        raw.words.set(node, raw.text.length);
        push(node.data, chain);
      }
      return !!node.data;
    }
    const start = raw.text.length;
    if (!isOdd(node)) for (const child of node.childNodes) inline(child, [...chain, node]);
    if (raw.text.length > start) return true;
    // Without a letter inside, it is an object and not a look.
    raw.atoms.set(start, node);
    push(ATOM, chain);
    return true;
  };
  const block = (node: Tree, path: readonly Tree[]): void => {
    let isOpen = false;
    let isEmpty = true;
    const end = () => {
      raw.lines.set(raw.text.length, path);
      raw.text += BREAK;
      isOpen = false;
      isEmpty = false;
    };
    for (const child of node.childNodes) {
      if (isBlock(child)) {
        if (isOpen) end();
        block(child, [...path, child]);
        isEmpty = false;
      } else isOpen = inline(child, []) || isOpen;
    }
    if (isOpen || (isEmpty && path.length)) end();
  };
  block(root, []);
  return raw;
}

// ── Places in a tree ──

/** The letter that `point` stands before, null where it is not in a text. */
export function letterAt(root: Tree, { path, offset }: RichTextTreePoint): number | null {
  let node: Tree | undefined = root;
  for (const index of path) node = node?.childNodes[index];
  const from = node && rawOf(root).words.get(node);
  return from === undefined ? null : from + offset;
}

/** Where `letter` begins in the texts of `root`, at the end of the text before
 *  it if there is one. Null when `root` does not have these letters, and
 *  between two that are not in a text. */
export function pointAt(root: Tree, letters: string, letter: number): RichTextTreePoint | null {
  const { text, words } = rawOf(root);
  if (text !== letters) return null;
  let found: { readonly node: Tree; readonly offset: number } | null = null;
  for (const [node, from] of words) {
    const offset = letter - from;
    if (offset < 0) break;
    if (offset > (node.data?.length ?? 0)) continue;
    found = { node, offset };
    if (offset > 0) break;
  }
  const path = found && pathTo(root, found.node);
  return found && path ? { path, offset: found.offset } : null;
}

function pathTo(root: Tree, wanted: Tree): number[] | null {
  for (const [index, child] of root.childNodes.entries()) {
    const path = child === wanted ? [] : pathTo(child, wanted);
    if (path) return [index, ...path];
  }
  return null;
}

/** Letters that are the same before (`from`) and after (`to`). */
export interface Kept {
  readonly from: number;
  readonly to: number;
  readonly length: number;
}

/** What stays of `before` in `after`. */
export function keptOf(before: Letters, after: Letters): Kept[] {
  const kept: Kept[] = [];
  let from = 0;
  let to = 0;
  const keep = (length: number) => {
    let start = 0;
    const end = (at: number) => {
      if (at > start) kept.push({ from: from + start, to: to + start, length: at - start });
      start = at + 1;
    };
    // A letter that only looks like a break or an object is not the same.
    for (let at = 0; at < length; at++) {
      const letter = before.text[from + at];
      if (letter !== BREAK && letter !== ATOM) continue;
      const isSame =
        before.lines.has(from + at) === after.lines.has(to + at) &&
        before.atoms.has(from + at) === after.atoms.has(to + at);
      if (!isSame) end(at);
    }
    end(length);
    from += length;
    to += length;
  };
  for (const { at, del, ins } of wordSplices(before.text, after.text)) {
    keep(at - from);
    from += del;
    to += ins.length;
  }
  keep(before.text.length - from);
  return kept;
}

let made = 0;
/** One that nobody else gives. */
const newId = (): string =>
  Math.floor(Math.random() * 2 ** 48).toString(36) + (made++ % 1296).toString(36);

/** `root` as a sequence. What is still there of `before` keeps its ids and
 *  places. */
export function sequenceOf(root: Tree, before: PageSequence | null = null): PageSequence {
  const raw = rawOf(root);
  const kept = before ? keptOf(before, raw) : [];
  const nodes = nodesOf(raw, before, kept);
  const node = (tree: Tree): PageNode => {
    const found = nodes.get(tree);
    if (!found) throw new Error("A shared page lost one of its blocks");
    return found;
  };
  return {
    text: raw.text,
    runs: joined(looksOf(raw, before, kept)),
    lines: new Map([...raw.lines].map(([at, path]) => [at, path.map(node)])),
    atoms: new Map([...raw.atoms].map(([at, tree]) => [at, node(tree)])),
  };
}

/** Neighbours with one look as one stretch. */
export function joined(runs: readonly PageRun[]): PageRun[] {
  const whole: PageRun[] = [];
  for (const run of runs) {
    const last = whole.at(-1);
    if (last?.to === run.from && sameParts(last.look, run.look))
      whole[whole.length - 1] = { ...last, to: run.to };
    else whole.push(run);
  }
  return whole;
}

/** The blocks and objects of a sequence, each once. */
export const nodesIn = ({ lines, atoms }: PageSequence): Set<PageNode> =>
  new Set([...[...lines.values()].flat(), ...atoms.values()]);

function nodesOf(
  raw: Raw,
  before: PageSequence | null,
  kept: readonly Kept[],
): Map<Tree, PageNode> {
  const was = new Map<Tree, PageNode>();
  const taken = new Set<PageNode>();
  const match = (now: Tree | undefined, old: PageNode | undefined) => {
    if (!now || !old || was.has(now) || taken.has(old)) return;
    was.set(now, old);
    taken.add(old);
  };
  const uses = new Map<string, number>();
  for (const { id } of before ? nodesIn(before) : []) uses.set(id, (uses.get(id) ?? 0) + 1);
  for (const { from, to, length } of before ? kept : [])
    for (let index = 0; index < length; index++) {
      match(raw.atoms.get(to + index), before?.atoms.get(from + index));
      const now = raw.lines.get(to + index);
      const old = before?.lines.get(from + index);
      if (now && old) matchPaths(now, old, match);
    }
  const nodes = new Map<Tree, PageNode>();
  const add = (now: Tree, tag: string) => {
    if (nodes.has(now)) return;
    const old = was.get(now);
    const parts = partsOf(now.attributes, old?.parts);
    const isSame = old?.tag === tag && sameParts(old.parts, parts);
    // One id can stand for two blocks, where one was cut in two by a block that
    // somebody else put there. What is changed is then only one of them.
    const id = old && (isSame || uses.get(old.id) === 1) ? old.id : newId();
    nodes.set(now, old && isSame ? old : { id, tag, parts });
  };
  for (const path of raw.lines.values()) for (const now of path) add(now, now.tagName ?? "");
  for (const now of raw.atoms.values()) {
    const { attributes, ...rest } = now;
    const isElement = !isOdd(now) && !now.childNodes.length;
    // One that is only its element (a line break) needs no id.
    if (isElement && !Object.keys(attributes).length && !was.get(now)?.id)
      nodes.set(now, { id: "", tag: now.tagName ?? "", parts: {} });
    else add(now, isElement ? (now.tagName ?? "") : JSON.stringify(rest));
  }
  return nodes;
}

/** Which of the blocks around a break were around it before. */
function matchPaths(
  now: readonly Tree[],
  old: readonly PageNode[],
  match: (now: Tree | undefined, old: PageNode | undefined) => void,
): void {
  const shorter = Math.min(now.length, old.length);
  const isSameLength = now.length === old.length;
  let head = 0;
  while (head < shorter && (isSameLength || now[head]?.tagName === old[head]?.tag)) {
    match(now[head], old[head]);
    head++;
  }
  for (let tail = 1; tail <= shorter - head; tail++) {
    if (now.at(-tail)?.tagName !== old.at(-tail)?.tag) return;
    match(now.at(-tail), old.at(-tail));
  }
}

function looksOf(raw: Raw, before: PageSequence | null, kept: readonly Kept[]): PageRun[] {
  const marks = new Map<Tree, Mark>();
  const old = marksBefore(before, kept);
  let last: { readonly to: number; readonly chain: readonly Tree[] } | null = null;
  return raw.runs.map(({ from, to, chain }) => {
    const candidates = [...old(from, to)];
    const taken = new Set<string>();
    const wanted = chain.map((node) => {
      const mark = marks.get(node);
      const tag = node.tagName ?? "";
      const said = (one?: Mark) => partsOf(node.attributes, one?.parts);
      const sameTag = candidates.filter((one) => tagOf(one) === tag);
      const found = mark
        ? sameTag.find(({ name }) => name === mark.name)
        : (sameTag.find((one) => sameParts(said(one), one.parts)) ?? sameTag[0]);
      if (found) candidates.splice(candidates.indexOf(found), 1);
      const parts = mark?.parts ?? said(found);
      let name = mark?.name ?? found?.name ?? tag;
      for (let nth = 2; keysOf({ name, parts }).some((key) => taken.has(key)); nth++)
        name = `${tag}#${String(nth)}`;
      for (const key of keysOf({ name, parts })) taken.add(key);
      return { name, parts, was: mark?.place ?? found?.place, isFixed: !!mark };
    });
    let now = placed(wanted);
    // An element right after its like is another one: its place says so.
    const beside: readonly Tree[] = last?.to === from ? last.chain : [];
    let shared = 0;
    while (shared < chain.length && chain[shared] === beside[shared]) shared++;
    const twin = beside[shared];
    const like = twin && marks.get(twin);
    const first = wanted[shared];
    if (like && first && !first.isFixed && sameMark(like, now[shared])) {
      const next = wanted.slice(shared + 1).find((one) => (one.was ?? -Infinity) > like.place);
      wanted[shared] = { ...first, was: (like.place + (next?.was ?? like.place + 1)) / 2 };
      now = placed(wanted);
    }
    chain.forEach((node, index) => {
      const mark = now[index];
      if (mark && !marks.has(node)) marks.set(node, mark);
    });
    last = { to, chain };
    return { from, to, look: lookOf(now) };
  });
}

/** Answers, for one stretch after the other, with the inline elements that were
 *  around the first of its letters that was there before. */
function marksBefore(before: PageSequence | null, kept: readonly Kept[]) {
  let next = 0;
  let run = 0;
  return (from: number, to: number): readonly Mark[] => {
    let span = kept[next];
    while (span && span.to + span.length <= from) span = kept[++next];
    if (!before || !span || span.to >= to) return [];
    const at = span.from + Math.max(from - span.to, 0);
    while ((before.runs[run]?.to ?? Infinity) <= at) run++;
    const found = before.runs[run];
    return found && found.from <= at ? marksOf(found.look) : [];
  };
}

// ── Back to a tree ──

interface Building extends Tree {
  readonly childNodes: Tree[];
}
const element = (tagName: string, parts: Parts = {}): Building => ({
  nodeType: 1,
  tagName,
  namespace: HTML,
  attributes: attributesOf(parts),
  childNodes: [],
});

/** An object as it stands in the page. */
export function atomOf({ tag, parts }: PageNode): Tree {
  if (!tag.startsWith("{")) return element(tag, parts);
  const said = JSON.parse(tag) as Tree;
  const attributes = attributesOf(parts);
  if (!said.attributeNamespaces) return { ...said, attributes };
  // Its attributes are shared one by one, and one of them can be gone.
  const attributeNamespaces = Object.fromEntries(
    Object.entries(said.attributeNamespaces).filter(([name]) => Object.hasOwn(attributes, name)),
  );
  return { ...said, attributes, attributeNamespaces };
}

/** The page a sequence says. Whatever two people made of it at once, every
 *  letter is in it and every element is whole. */
export function treeOf(sequence: PageSequence): Tree {
  const root: Building = { nodeType: 11, namespace: null, attributes: {}, childNodes: [] };
  const letters = lettersOf(sequence);
  let open: { readonly node: PageNode; readonly built: Building }[] = [];
  let start = 0;
  const line = (end: number, path: readonly PageNode[]) => {
    let shared = 0;
    while (shared < path.length && open[shared]?.node === path[shared]) shared++;
    open = open.slice(0, shared);
    const inner = () => open.at(-1)?.built ?? root;
    for (const node of path.slice(shared)) {
      const built = element(node.tag, node.parts);
      inner().childNodes.push(built);
      open.push({ node, built });
    }
    let into = inner();
    // Letters that lost their own paragraph, and stand in a rule or right after
    // others now, get another one.
    const isRule = into.tagName === "HR";
    if (end > start && (isRule || isWord(into.childNodes.at(-1)))) {
      if (isRule) into = open.at(-2)?.built ?? root;
      const own = element("P");
      into.childNodes.push(own);
      into = own;
    }
    letters(into.childNodes, start, end);
    start = end + 1;
  };
  for (const [at, path] of sequence.lines) line(at, path);
  // The last break can be gone, with somebody's letters after it.
  if (start < sequence.text.length) line(sequence.text.length, [{ id: "", tag: "P", parts: {} }]);
  return root;
}

/** Whether what comes after `node` would run into it. */
const isWord = (node: Tree | undefined): boolean =>
  !!node && (node.nodeType !== 1 || INLINE.has(node.tagName ?? ""));

/** Puts one line after the other into the block it is given. */
function lettersOf({ text, runs, atoms }: PageSequence) {
  let next = 0;
  return (into: Tree[], start: number, end: number): void => {
    let open: { readonly mark: Mark; readonly built: Building }[] = [];
    for (; next < runs.length; next++) {
      const run = runs[next];
      if (!run || run.from >= end) return;
      const marks = marksOf(run.look);
      let shared = 0;
      while (shared < marks.length && sameMark(open[shared]?.mark, marks[shared])) shared++;
      open = open.slice(0, shared);
      for (const mark of marks.slice(shared)) {
        const built = element(tagOf(mark), mark.parts);
        (open.at(-1)?.built.childNodes ?? into).push(built);
        open.push({ mark, built });
      }
      const children = open.at(-1)?.built.childNodes ?? into;
      let at = Math.max(run.from, start);
      const words = (to: number) => {
        const data = text.slice(at, to);
        if (data)
          children.push({ nodeType: 3, namespace: null, attributes: {}, childNodes: [], data });
        at = to + 1;
      };
      for (let index = at; index < run.to; index++) {
        const atom = text[index] === ATOM ? atoms.get(index) : undefined;
        if (!atom) continue;
        words(index);
        if (atom.tag) children.push(atomOf(atom));
      }
      words(run.to);
    }
  };
}
