// The shared page: one text whose letters carry their look, and one map with
// the blocks and objects by id. Two people in different places, and two who
// give the same words different looks, never write over each other: Yjs merges
// letter by letter, and an attribute at a time.
//
// Whatever somebody else puts in it, `read` gives a page: what it cannot use is
// left out. What the page may be made of is the editor's to say (collabAdmit).
//
// The names here are what every Yore on the other side reads: a change of what
// they mean needs names of its own.

import { Y } from "../../vendor/yjs/yjs.mjs";
import {
  checkedRichTextTree,
  richInnerHtml,
  type RichTextTreeNode,
} from "../../sdk/gui/rich-text-codec.ts";
import {
  ATOM,
  atomOf,
  BREAK,
  joined,
  keptOf,
  nodesIn,
  sameParts,
  sequenceOf,
  type Kept,
  type PageNode,
  type PageRun,
  type PageSequence,
  type Parts,
} from "./share-sequence.ts";

/** A break's attribute: the ids of the blocks it stands in, outermost first. */
const IN = "in";
/** Says that the page is shared in this form, whatever is in it. */
const FORM = "form";

/** An element's name, and the name of an attribute, that a page can be made of. */
const TAG = /^[A-Z][A-Z0-9]*$/u;
const LOOK = /^[A-Z][A-Z0-9]*(?:#\d+)?(?: [^\s/<>="'\0]+)?$/u;
const PART = /^[^\s/<>="'\0]+$/u;
/** So many elements around a letter are the most that are read. */
const DEEPEST = 200;

/** What an editor holds, and where each letter of it is in the shared text. */
export interface ShownPage {
  readonly sequence: PageSequence;
  /** By the letter's offset in the editor; one that is not shared has none. */
  readonly at: ReadonlyMap<number, number>;
}

export function sharedPage(doc: Y.Doc) {
  const text = doc.getText("page-text-1");
  const nodes = doc.getMap<unknown>("page-nodes-1");

  /** The blocks and objects by id. What somebody else wrote may be anything. */
  function readNodes(): Map<string, { tag?: string; readonly parts: Record<string, string> }> {
    const found = new Map<string, { tag?: string; readonly parts: Record<string, string> }>();
    for (const [key, value] of nodes.entries()) {
      if (typeof value !== "string") continue;
      const space = key.indexOf(" ");
      const id = space < 0 ? key : key.slice(0, space);
      let node = found.get(id);
      if (!node) found.set(id, (node = { parts: {} }));
      if (space < 0) node.tag = value;
      else if (PART.test(key.slice(space + 1))) node.parts[key.slice(space + 1)] = value;
    }
    return found;
  }

  /** The page as it is shared now. Reading never mends anything in the shared
   *  page: two who do that at once would each add the same. */
  function read(): PageSequence {
    const byId = readNodes();
    const node = (id: string, isBlock: boolean): PageNode => {
      const { tag = "", parts = {} } = byId.get(id) ?? {};
      if (TAG.test(tag)) return { id, tag, parts };
      if (isBlock) return { id, tag: "DIV", parts };
      return isObject({ id, tag, parts }) ? { id, tag, parts } : { id, tag: "", parts };
    };
    let letters = "";
    const runs: PageRun[] = [];
    const lines = new Map<number, readonly PageNode[]>();
    const atoms = new Map<number, PageNode>();
    let last: readonly PageNode[] = [];
    const endLine = (ids: readonly string[]) => {
      let shared = 0;
      while (shared < ids.length && last[shared]?.id === ids[shared]) shared++;
      // A second break in a block is the end of another one like it.
      if (shared === ids.length && shared === last.length) shared = Math.max(shared - 1, 0);
      last = [...last.slice(0, shared), ...ids.slice(shared).map((id) => node(id, true))];
      lines.set(letters.length, last);
      letters += BREAK;
    };
    for (const { insert, attributes = {} } of text.toDelta() as {
      insert: unknown;
      attributes?: Record<string, unknown>;
    }[]) {
      const said = insert as { line?: unknown; node?: unknown; tag?: unknown } | null;
      if (typeof insert !== "string" && said?.line !== undefined) {
        const ids = attributes[IN];
        endLine(typeof ids === "string" ? ids.split(" ").filter(Boolean).slice(0, DEEPEST) : []);
        continue;
      }
      const from = letters.length;
      if (typeof insert === "string") letters += insert;
      else {
        const id = typeof said?.node === "string" ? said.node : "";
        const tag = typeof said?.tag === "string" && TAG.test(said.tag) ? said.tag : "";
        atoms.set(from, id ? node(id, false) : { id: "", tag, parts: {} });
        letters += ATOM;
      }
      const look = Object.fromEntries(
        Object.entries(attributes)
          .filter(
            (entry): entry is [string, string] =>
              entry[0] !== IN && typeof entry[1] === "string" && LOOK.test(entry[0]),
          )
          .slice(0, DEEPEST),
      );
      runs.push({ from, to: letters.length, look });
    }
    return { text: letters, runs: joined(runs), lines, atoms };
  }

  /** `tree`, which an editor shows of the page as it is shared now. */
  function shownAs(tree: RichTextTreeNode): ShownPage {
    const shared = read();
    const sequence = sequenceOf(tree, shared);
    const at = new Map<number, number>();
    for (const { from, to, length } of keptOf(shared, sequence))
      for (let index = 0; index < length; index++) at.set(to + index, from + index);
    return { sequence, at };
  }

  /** Writes the edit that made `next` of what was shown, and nothing else. The
   *  page has to be the one it was shown of. */
  function write({ sequence: before, at }: ShownPage, next: PageSequence): void {
    writeNodes(before, next);
    // From the first letter to the last; done from the last, so that no offset
    // moves before it is used.
    const steps: (() => void)[] = [];
    let from = 0;
    let to = 0;
    let place = 0;
    const replace = (end: number, newEnd: number) => {
      const start = place;
      if (newEnd > to) {
        const range = [to, newEnd] as const;
        steps.push(() => {
          insert(start, next, ...range);
        });
      }
      for (const { first, count } of placesOf(at, from, end)) {
        place = first + count;
        steps.push(() => {
          text.delete(first, count);
        });
      }
      from = end;
      to = newEnd;
    };
    for (const { from: start, to: newStart, length } of sameObjects(before, next)) {
      replace(start, newStart);
      steps.push(...formats(before, next, { from, to, length }, at));
      for (const { first, count } of placesOf(at, from, from + length)) place = first + count;
      from += length;
      to += length;
    }
    replace(before.text.length, next.text.length);
    for (const step of steps.reverse()) step();
  }

  function insert(place: number, next: PageSequence, from: number, to: number): void {
    // In one go: Yjs looks for the place of each single insert from the start.
    const delta: object[] = place ? [{ retain: place }] : [];
    for (const { from: start, to: end, look } of pieces(next, from, to)) {
      const path = next.lines.get(start);
      const atom = next.atoms.get(start);
      if (path) delta.push({ insert: { line: 1 }, attributes: { [IN]: idsOf(path) } });
      else {
        const object = atom && (atom.id ? { node: atom.id } : { tag: atom.tag });
        delta.push({ insert: object ?? next.text.slice(start, end), attributes: { ...look } });
      }
    }
    text.applyDelta(delta);
  }

  /** The steps that give letters which stay another look or other blocks. */
  function* formats(
    before: PageSequence,
    next: PageSequence,
    { from, to, length }: Kept,
    at: ReadonlyMap<number, number>,
  ): Generator<() => void> {
    const old = [...pieces(before, from, from + length)];
    let first = 0;
    for (const piece of pieces(next, to, to + length)) {
      const start = piece.from - to + from;
      const end = piece.to - to + from;
      const path = next.lines.get(piece.from);
      const was = before.lines.get(start);
      while ((old[first]?.to ?? Infinity) <= start) first++;
      for (let index = first; (old[index]?.from ?? Infinity) < end; index++) {
        const one = old[index];
        const change =
          path && was
            ? changeOf({ [IN]: idsOf(was) }, { [IN]: idsOf(path) })
            : one && changeOf(one.look, piece.look);
        if (!one || !change) continue;
        for (const range of placesOf(at, Math.max(one.from, start), Math.min(one.to, end)))
          yield () => {
            text.format(range.first, range.count, { ...change });
          };
      }
    }
  }

  function writeNodes(before: PageSequence, next: PageSequence): void {
    const known = new Map([...nodesIn(before)].map((node) => [node.id, node]));
    for (const { id, tag, parts } of nodesIn(next)) {
      const old = known.get(id);
      if (!id || (old?.tag === tag && sameParts(old.parts, parts))) continue;
      if (old?.tag !== tag) nodes.set(id, tag);
      for (const [name, entry] of Object.entries(parts))
        if (old?.parts[name] !== entry) nodes.set(`${id} ${name}`, entry);
      for (const name of Object.keys(old?.parts ?? {}))
        if (parts[name] === undefined) nodes.delete(`${id} ${name}`);
    }
  }

  /** The place before or after one letter, wherever that goes. */
  const beside = (letter: number, side: "before" | "after") =>
    Y.createRelativePositionFromTypeIndex(
      text,
      side === "after" ? letter + 1 : letter,
      side === "after" ? -1 : 0,
    );

  return {
    /** What the page is kept in. */
    types: { text, nodes },
    /** Whether the page is shared in this form. */
    isHere: () => nodes.size > 0,
    /** Whether a change is one of the page. */
    isChangedBy: (transaction: Y.Transaction): boolean => {
      const changed: ReadonlyMap<unknown, unknown> = transaction.changedParentTypes;
      return changed.has(text) || changed.has(nodes);
    },
    /** Shares `page`, where none is shared yet. */
    seed(page: PageSequence): void {
      nodes.set(FORM, 1);
      write({ sequence: EMPTY, at: new Map() }, page);
    },
    read,
    shownAs,
    write,
    beside,
    /** The place of a caret at an offset of the page. It stays in its paragraph. */
    caretAt: (offset: number, { lines }: PageSequence) =>
      offset === 0 || lines.has(offset - 1)
        ? beside(offset, "before")
        : beside(offset - 1, "after"),
    /** Which letter such a place, held in any copy, is before here. */
    letterAt: (place: Y.RelativePosition): number | null =>
      Y.createAbsolutePositionFromRelativePosition(place, doc)?.index ?? null,
  };
}
export type SharedPage = ReturnType<typeof sharedPage>;

const EMPTY: PageSequence = { text: "", runs: [], lines: new Map(), atoms: new Map() };
const idsOf = (path: readonly PageNode[]): string => path.map(({ id }) => id).join(" ");

/** What stays, without the objects that became others. */
function* sameObjects(before: PageSequence, next: PageSequence): Generator<Kept> {
  for (const { from, to, length } of keptOf(before, next)) {
    let start = 0;
    for (let index = 0; index < length; index++) {
      if (before.atoms.get(from + index)?.id === next.atoms.get(to + index)?.id) continue;
      yield { from: from + start, to: to + start, length: index - start };
      start = index + 1;
    }
    yield { from: from + start, to: to + start, length: length - start };
  }
}

/** Where the letters from `from` to `end` are in the shared text, side by side
 *  ones together. */
function* placesOf(
  at: ReadonlyMap<number, number>,
  from: number,
  end: number,
): Generator<{ readonly first: number; readonly count: number }> {
  let first = -1;
  let count = 0;
  for (let index = from; index < end; index++) {
    const place = at.get(index);
    if (place !== undefined && place === first + count) {
      count++;
      continue;
    }
    if (count) yield { first, count };
    first = place ?? -1;
    count = place === undefined ? 0 : 1;
  }
  if (count) yield { first, count };
}

/** Whether an object can stand in a page as it is, with its attributes. */
function isObject(node: PageNode): boolean {
  try {
    const childNodes = [atomOf(node)];
    // A name that no HTML can have is refused in writing it.
    richInnerHtml(
      checkedRichTextTree({ nodeType: 11, namespace: null, attributes: {}, childNodes }),
    );
    return true;
  } catch {
    return false;
  }
}

/** The stretches between `from` and `to`, each break and object by itself. */
function* pieces(page: PageSequence, from: number, to: number): Generator<PageRun> {
  let run = page.runs.findIndex((one) => one.to > from);
  for (let at = from; at < to; ) {
    if (page.lines.has(at)) {
      yield { from: at, to: at + 1, look: {} };
      at++;
      continue;
    }
    while (run >= 0 && (page.runs[run]?.to ?? Infinity) <= at) run++;
    const { to: end = at + 1, look = {} } = page.runs[run] ?? {};
    let next = at + 1;
    if (!page.atoms.has(at)) while (next < Math.min(end, to) && !page.atoms.has(next)) next++;
    yield { from: at, to: next, look };
    at = next;
  }
}

/** What makes one look of another, null where they are the same. */
function changeOf(before: Parts, after: Parts): Record<string, string | null> | null {
  if (sameParts(before, after)) return null;
  const change: Record<string, string | null> = {};
  for (const name of Object.keys(before)) if (after[name] === undefined) change[name] = null;
  for (const [name, entry] of Object.entries(after))
    if (before[name] !== entry) change[name] = entry;
  return change;
}
