// People who write one page at once, for the tests of its sharing: an editor
// without a screen, a network that delivers when it is told to, and edits like a
// person's, at random but the same for the same seed.

import {
  admitRichHtmlTree,
  decodeRichTextDocument,
  editRichTree,
  richInnerHtml,
  richTextDocumentPolicy,
  type RichTextEdit,
  type RichTextHistoryOwner,
  type RichTextHistoryStep,
  type RichTextTreeNode,
  type RichTextTreePoint,
} from "../../../sdk/gui/rich-text-codec.ts";
import { Y } from "../../../vendor/yjs/yjs.mjs";
import { writtenPage } from "../document-storage.ts";
import { admittedPage } from "../peer-snapshot.ts";
import {
  createPageBinding,
  type PageCheckpoint,
  type PageContent,
  type PageShareEntry,
} from "../share-binding.ts";
import { choosePageForm } from "../share-form.ts";

const policy = richTextDocumentPolicy(() => true);

export const pageOf = (html: string): RichTextTreeNode => decodeRichTextDocument(html, policy).root;

/** What a tree is, whichever objects and fields it is made of. */
function shapeOf(node: RichTextTreeNode): unknown {
  const { nodeType, tagName = "", namespace, data = "", attributes, childNodes } = node;
  return [nodeType, tagName, namespace, data, Object.entries(attributes), childNodes.map(shapeOf)];
}

/** The editor as the sharing sees it. */
export class HeadlessPage implements PageShareEntry {
  tree: RichTextTreeNode;
  /** How often it was given a page. */
  given = 0;
  /** Runs once, while the next page is on its way in. */
  meanwhile: (() => void) | null = null;
  /** Takes no edits, as an editor that holds another tree than they are for. */
  isRefusing = false;
  /** How often it refused. */
  refused = 0;
  /** The step the last edit is in, when the editor says one. */
  step: RichTextHistoryStep | null = null;
  /** Who does Undo and Redo while the page is shared. */
  historyOwner: RichTextHistoryOwner | null = null;

  constructor(html: string) {
    this.tree = pageOf(html);
  }

  get html(): string {
    return richInnerHtml(this.tree);
  }
  set html(html: string) {
    this.tree = pageOf(html);
  }

  /** Edits have to make exactly the page that they are for. */
  private make(edits: readonly RichTextEdit[], tree: RichTextTreeNode): void {
    this.tree = edits.reduce(editRichTree, this.tree);
    if (JSON.stringify(shapeOf(this.tree)) !== JSON.stringify(shapeOf(tree)))
      throw new Error(`The edits make another page: ${this.html}`);
  }

  /** Changes the text between two marks of its HTML. */
  replace(part: string, by: string): void {
    if (!this.html.includes(part)) throw new Error(`The page has no ${part}: ${this.html}`);
    this.html = this.html.replace(part, by);
  }

  edit(random: () => number, letters: () => string): void {
    this.tree = admitRichHtmlTree(edited(this.tree, random, letters), policy).root;
  }

  collabRead = (): string => this.html;
  collabCheckpointDocument = async (): Promise<PageCheckpoint> => {
    await Promise.resolve();
    return { source: this.html, tree: this.tree, ...(this.step ? { step: this.step } : {}) };
  };
  collabReceive = async (content: PageContent, over: PageCheckpoint): Promise<string | null> => {
    const { meanwhile } = this;
    this.meanwhile = null;
    meanwhile?.();
    await Promise.resolve();
    if (this.html !== over.source) return null;
    if (this.isRefusing && "tree" in content && content.edits) {
      this.refused++;
      throw new Error("Rich change makes a tree no document can hold");
    }
    this.given++;
    if ("tree" in content && content.edits) this.make(content.edits, content.tree);
    else this.tree = this.collabAdmit(content);
    return this.html;
  };
  collabAdmit = (content: PageContent): RichTextTreeNode => admittedPage(content, policy);
  collabWritten = (at: PageCheckpoint) => writtenPage(at, policy);
  collabHistory = (owner: RichTextHistoryOwner | null): void => {
    this.historyOwner = owner;
  };
}

/** Joins shared documents. What one says waits until it is delivered. */
export function network(docs: readonly Y.Doc[]) {
  const waiting: { readonly from: Y.Doc; readonly to: Y.Doc; readonly update: Uint8Array }[] = [];
  for (const from of docs)
    from.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "remote") return;
      for (const to of docs) if (to !== from) waiting.push({ from, to, update });
    });
  const deliver = (index: number) => {
    const [one] = waiting.splice(index, 1);
    if (one) Y.applyUpdate(one.to, one.update, "remote");
  };
  return {
    waiting,
    /** Any of them, whichever was said first. */
    deliverAny: (random: () => number) => {
      deliver(Math.floor(random() * waiting.length));
    },
    /** The first that one of them said to another, as over a connection. */
    deliverNext: (random: () => number) => {
      const any = waiting[Math.floor(random() * waiting.length)];
      deliver(waiting.findIndex(({ from, to }) => from === any?.from && to === any.to));
    },
    deliverAll: () => {
      while (waiting.length) deliver(0);
    },
  };
}

/** People who share `html` as a page, the first of them the host. */
export async function people(html: string, count: number, trace?: (...values: unknown[]) => void) {
  const docs = Array.from({ length: count }, () => new Y.Doc());
  const net = network(docs);
  const pages = docs.map((_, index) => new HeadlessPage(index ? "" : html));
  const all = docs.map((ydoc, index) => {
    const entry = pages[index] ?? new HeadlessPage("");
    const binding = createPageBinding({ ydoc, entry, forms: choosePageForm, trace });
    return { page: entry, push: () => binding.push(), binding };
  });
  await all[0]?.binding.seed();
  for (const { binding } of all) binding.observe();
  const settle = async () => {
    do {
      net.deliverAll();
      for (const { push } of all) await push();
    } while (net.waiting.length);
  };
  await settle();
  return {
    all,
    docs,
    net,
    pages,
    settle,
    end: async () => {
      for (const { binding } of all) await binding.unobserve();
      for (const doc of docs) doc.destroy();
    },
  };
}

/** The text node and offset after `mark` in a page. */
export function after(root: RichTextTreeNode, mark: string): RichTextTreePoint {
  const find = (node: RichTextTreeNode, path: readonly number[]): RichTextTreePoint | null => {
    const at = node.data?.indexOf(mark) ?? -1;
    if (at >= 0) return { path, offset: at + mark.length };
    for (const [index, child] of node.childNodes.entries()) {
      const found = find(child, [...path, index]);
      if (found) return found;
    }
    return null;
  };
  const found = find(root, []);
  if (!found) throw new Error(`The page has no ${mark}`);
  return found;
}

/** Numbers from 0 to 1, always the same ones for a seed. */
export function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Letters that no page has and nobody writes twice, so that each can be looked
 *  for afterwards. */
export function countedLetters() {
  const all: string[] = [];
  return {
    all,
    next: (): string => {
      const letter = String.fromCharCode(0x4e00 + all.length);
      all.push(letter);
      return letter;
    },
  };
}
const isCounted = (text: string): boolean => /[\u4e00-\u9fff]/u.test(text);

// ── One edit ──

interface Draft extends RichTextTreeNode {
  tagName?: string;
  data?: string;
  attributes: Record<string, string>;
  childNodes: Draft[];
}
const element = (
  tagName: string,
  attributes: Record<string, string>,
  childNodes: Draft[],
): Draft => ({
  nodeType: 1,
  namespace: "http://www.w3.org/1999/xhtml",
  tagName,
  attributes,
  childNodes,
});
const words = (data: string): Draft => ({
  nodeType: 3,
  namespace: null,
  attributes: {},
  childNodes: [],
  data,
});
const draftOf = (node: RichTextTreeNode): Draft => ({
  ...node,
  attributes: { ...node.attributes },
  childNodes: node.childNodes.map(draftOf),
});
const BLOCKS = ["P", "LI", "H1", "TD"];
const LOOKS = ["B", "I", "SPAN"];

interface Place {
  readonly text: Draft;
  /** Everything around it, outermost first. */
  readonly around: readonly Draft[];
}
function placesIn(node: Draft, around: readonly Draft[] = []): Place[] {
  return node.childNodes.flatMap((child) =>
    child.nodeType === 3
      ? [{ text: child, around: [...around, node] }]
      : placesIn(child, [...around, node]),
  );
}

/** `tree` after one edit: letters typed or removed, a format, Enter, two
 *  paragraphs joined, a list, an alignment, a heading. */
export function edited(
  tree: RichTextTreeNode,
  random: () => number,
  letters: () => string,
): RichTextTreeNode {
  const root = draftOf(tree);
  const upTo = (count: number) => Math.floor(random() * count);
  const places = placesIn(root);
  const place = places[upTo(places.length)];
  if (!place) {
    root.childNodes.push(element("P", {}, [words(letters())]));
    return root;
  }
  const { text, around } = place;
  const data = text.data ?? "";
  const parent = around.at(-1) ?? root;
  const at = upTo(data.length + 1);
  const depth = around.findLastIndex(({ tagName }) => BLOCKS.includes(tagName ?? ""));
  const block = around[depth];
  const outer = around[depth - 1];
  const index = parent.childNodes.indexOf(text);
  const cut = (end: number) => [data.slice(0, at), data.slice(end)] as const;
  const kind = random();

  if (kind < 0.45 || !block || !outer) {
    const [before, after] = cut(at);
    text.data = `${before}x${letters()}${after}`;
  } else if (kind < 0.65) {
    const end = Math.min(data.length, at + 1 + upTo(6));
    const [before, after] = cut(end);
    const color = `color:${["red", "blue", "green"][upTo(3)] ?? ""}`;
    const look =
      [element("B", {}, []), element("I", {}, []), element("SPAN", { style: color }, [])][
        upTo(4)
      ] ?? element("SPAN", { style: `font-size:${String(10 + upTo(9))}px` }, []);
    look.childNodes.push(words(data.slice(at, end)));
    if (end > at) parent.childNodes.splice(index, 1, words(before), look, words(after));
  } else if (kind < 0.72) {
    if (LOOKS.includes(parent.tagName ?? "")) {
      const siblings = around.at(-2)?.childNodes ?? [];
      siblings.splice(siblings.indexOf(parent), 1, ...parent.childNodes);
    }
  } else if (kind < 0.8) {
    if (parent === block) {
      const [before, after] = cut(at);
      const rest = block.childNodes.splice(index + 1);
      text.data = before;
      const next = element(block.tagName ?? "P", { ...block.attributes }, [words(after), ...rest]);
      outer.childNodes.splice(outer.childNodes.indexOf(block) + 1, 0, next);
    }
  } else if (kind < 0.86) {
    const own = outer.childNodes.indexOf(block);
    const before = outer.childNodes[own - 1];
    if (before?.tagName === block.tagName) {
      before.childNodes.push(...block.childNodes);
      outer.childNodes.splice(own, 1);
    }
  } else if (kind < 0.92) {
    if (block.tagName === "P")
      outer.childNodes.splice(
        outer.childNodes.indexOf(block),
        1,
        element("UL", {}, [element("LI", {}, block.childNodes)]),
      );
  } else if (kind < 0.94) {
    block.attributes = {
      ...block.attributes,
      style: `text-align:${random() < 0.5 ? "left" : "center"}`,
    };
  } else if (kind < 0.96) {
    if (block.tagName === "P") block.tagName = "H1";
    else if (block.tagName === "H1") block.tagName = "P";
  } else {
    const end = Math.min(data.length, at + 2);
    // What somebody typed stays, so that it can be looked for.
    if (!isCounted(data.slice(at, end))) text.data = cut(end).join("");
  }
  for (const { childNodes } of [root, ...placesIn(root).flatMap((one) => one.around)])
    for (let last = childNodes.length - 1; last >= 0; last--)
      if (childNodes[last]?.data === "") childNodes.splice(last, 1);
  return root;
}
