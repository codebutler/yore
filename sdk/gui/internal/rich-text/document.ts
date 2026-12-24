import { richEmbedLayoutAttributes } from "../../../platform/renderer/rich-text-style.ts";
import { isRichEmbed } from "../../../platform/renderer/rich-text-embeds.ts";
import { movedOffset } from "./moved-offset.ts";
import { richReplacementRanges } from "../../../platform/renderer/rich-text-replacements.ts";
import { normalizeRichPasteHtml } from "../../../platform/renderer/rich-paste-normalize.ts";
import type { RichDocumentSnapshot } from "../../../platform/renderer/rich-editing-contract.ts";
export type { RichDocumentSnapshot } from "../../../platform/renderer/rich-editing-contract.ts";
import type {
  RichTextTreeSelection,
  RichTextTreePoint,
} from "../../../platform/renderer/rich-text-contract.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import {
  initialRichCaret,
  richSelectionOffsets,
  richSelectionPoints,
  richTreePoint,
} from "./selection.ts";
import { buildOffsetMap, type OffsetMapOpts } from "../../../platform/text-offsets.ts";
import { enforceRichFontMark, setRichInlineMark, type RichInlineMark } from "./marks.ts";
import { replaceRichRange, richTextLeaf, richPasteNodes } from "./range.ts";
import { validEditingBidi, type EditingSelection } from "../editing-session-contract.ts";
import {
  parseRichHtml,
  admitRichHtmlTree,
  type RichHtmlNode,
  type RichHtmlPolicy,
} from "../../../platform/renderer/rich-text-html.ts";

/** Paths index structural children, never serialized markup or offset text. */
export type RichNodePath = readonly number[];
export type RichTreeEdit =
  | {
      readonly type: "text";
      readonly path: RichNodePath;
      readonly from: number;
      readonly to: number;
      readonly text: string;
    }
  | {
      readonly type: "attributes";
      readonly path: RichNodePath;
      readonly attributes: Readonly<Record<string, string>>;
    }
  | {
      readonly type: "children";
      readonly path: RichNodePath;
      readonly from: number;
      readonly to: number;
      readonly children: readonly RichHtmlNode[];
    };

interface HistoryEntry {
  readonly id: number;
  readonly label: string;
  readonly before: RichDocumentSnapshot;
  readonly after: RichDocumentSnapshot;
}
export interface RichDocumentState {
  readonly revision: number;
  readonly current: RichDocumentSnapshot;
  readonly undo: readonly HistoryEntry[];
  readonly redo: readonly HistoryEntry[];
}
export interface RichDocumentOptions {
  readonly policy: RichHtmlPolicy;
  readonly offsets?: OffsetMapOpts;
}

function selectionFor(
  root: RichHtmlNode,
  selection: EditingSelection,
  options: RichDocumentOptions,
) {
  const length = buildOffsetMap(root, options.offsets).length;
  if (
    !Number.isInteger(selection.anchor) ||
    !Number.isInteger(selection.focus) ||
    selection.anchor < 0 ||
    selection.focus < 0 ||
    selection.anchor > length ||
    selection.focus > length ||
    !validEditingBidi(selection.bidi)
  )
    throw new Error("Rich selection is outside document offsets");
  return Object.freeze({
    ...selection,
    ...(selection.bidi ? { bidi: Object.freeze({ ...selection.bidi }) } : {}),
  });
}

export function createRichDocument(
  source: string,
  options: RichDocumentOptions,
): RichDocumentState {
  const parsed = parseRichHtml(source, options.policy);
  return createRichDocumentFromAdmitted(parsed, source, options);
}

/** A decoded tree enters the same document baseline without an HTML parser
 * round trip that could repair or move structural nodes. */
export function createRichDocumentFromTree(
  root: RichHtmlNode,
  options: RichDocumentOptions,
): RichDocumentState {
  const admitted = admitRichHtmlTree(root, options.policy);
  return createRichDocumentFromAdmitted(admitted, admitted.html, options);
}

function createRichDocumentFromAdmitted(
  parsed: ReturnType<typeof parseRichHtml>,
  source: string,
  options: RichDocumentOptions,
): RichDocumentState {
  const caret = initialRichCaret(parsed.root, options.offsets);
  return Object.freeze({
    revision: 0,
    current: Object.freeze({
      ...parsed,
      source,
      selection: Object.freeze({ anchor: 0, focus: 0 }),
      ...(caret ? { treeSelection: Object.freeze({ anchor: caret, focus: caret }) } : {}),
    }),
    undo: Object.freeze([]),
    redo: Object.freeze([]),
  });
}

/** Adopt a complete remote snapshot. Coarse collaboration cannot replay local
 * history across an unrelated tree, so an actual change establishes a new
 * history baseline. Equivalent admitted markup preserves the current source.
 * The selection stays at the text it was at, in its direction; old structural
 * paths and bidi geometry do not address the replacement tree. */
export function receiveRichDocument(
  state: RichDocumentState,
  source: string,
  options: RichDocumentOptions,
): RichDocumentState {
  return receiveAdmittedDocument(state, createRichDocument(source, options), options);
}

/** Structural remote admission shares HTML's history and selection rules.
 * A peer's explicit structural revision may replace a different tree with the
 * same HTML projection; an equal admitted tree still preserves local history. */
export function receiveRichTreeDocument(
  state: RichDocumentState,
  root: RichHtmlNode,
  options: RichDocumentOptions,
  adoptEquivalentStructure = false,
): RichDocumentState {
  return receiveAdmittedDocument(
    state,
    createRichDocumentFromTree(root, options),
    options,
    adoptEquivalentStructure,
  );
}

function sameRecord(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined,
): boolean {
  const a = left ?? {},
    b = right ?? {};
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function sameRichTree(left: RichHtmlNode, right: RichHtmlNode): boolean {
  if (left === right) return true;
  if (
    left.nodeType !== right.nodeType ||
    left.data !== right.data ||
    left.tagName !== right.tagName ||
    left.namespace !== right.namespace ||
    !sameRecord(left.attributes, right.attributes) ||
    !sameRecord(left.attributeNamespaces, right.attributeNamespaces) ||
    left.childNodes.length !== right.childNodes.length
  )
    return false;
  if (Boolean(left.templateContent) !== Boolean(right.templateContent)) return false;
  if (
    left.templateContent &&
    right.templateContent &&
    !sameRichTree(left.templateContent, right.templateContent)
  )
    return false;
  return left.childNodes.every((child, index) => {
    const other = right.childNodes[index];
    return other !== undefined && sameRichTree(child, other);
  });
}

function receiveAdmittedDocument(
  state: RichDocumentState,
  received: RichDocumentState,
  options: RichDocumentOptions,
  adoptEquivalentStructure = false,
): RichDocumentState {
  if (
    received.current.html === state.current.html &&
    (!adoptEquivalentStructure || sameRichTree(received.current.root, state.current.root))
  )
    return state;
  const before = buildOffsetMap(state.current.root, options.offsets).text;
  const after = buildOffsetMap(received.current.root, options.offsets).text;
  const selection = Object.freeze({
    anchor: movedOffset(before, after, state.current.selection.anchor),
    focus: movedOffset(before, after, state.current.selection.focus),
  });
  // A caret stands beside the letter before it, in the look that letter has: what
  // is typed next goes on there, and needs no SPAN of its own for each letter.
  const isCaret = selection.anchor === selection.focus;
  const treeSelection =
    isCaret && selection.anchor === 0
      ? received.current.treeSelection
      : isCaret
        ? richSelectionPoints(received.current.root, selection, options.offsets)
        : undefined;
  return Object.freeze({
    ...received,
    revision: state.revision + 1,
    current: Object.freeze({
      html: received.current.html,
      root: received.current.root,
      source: received.current.source,
      ...(treeSelection ? { treeSelection } : {}),
      selection,
    }),
  });
}

function assertRevision(state: RichDocumentState, revision: number) {
  if (revision !== state.revision) throw new Error("Rich transaction has a stale base revision");
}
function range(from: number, to: number, length: number) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > length)
    throw new Error("Rich structural edit range is invalid");
}
function updateAt(
  root: RichHtmlNode,
  path: RichNodePath,
  update: (node: RichHtmlNode) => RichHtmlNode,
): RichHtmlNode {
  const visit = (node: RichHtmlNode, depth: number): RichHtmlNode => {
    if (depth === path.length) return update(node);
    const index = path[depth];
    if (
      index === undefined ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= node.childNodes.length
    )
      throw new Error("Rich structural edit path is invalid");
    return {
      ...node,
      childNodes: node.childNodes.map((child, i) =>
        i === index ? visit(child, depth + 1) : child,
      ),
    };
  };
  return visit(root, 0);
}

/** Atomic document transaction. Steps address the result of preceding steps.
 * Parsing, policy or selection failures leave the input state and history intact.
 * This leaf runs in the document owner; host/session admission stays in the
 * existing editing lifetime protocol. No renderer is a second document owner. */
export function transactRichDocument(
  state: RichDocumentState,
  transaction: {
    readonly baseRevision: number;
    readonly label: string;
    readonly edits: readonly RichTreeEdit[];
    readonly selection: EditingSelection;
    readonly treeSelection?: RichTextTreeSelection;
  },
  options: RichDocumentOptions,
): RichDocumentState {
  assertRevision(state, transaction.baseRevision);
  let root = state.current.root;
  for (const edit of transaction.edits)
    root = updateAt(root, edit.path, (node) => {
      if (edit.type === "text") {
        if (node.nodeType !== 3) throw new Error("Rich text edit requires a text leaf");
        const text = node.data ?? "";
        range(edit.from, edit.to, text.length);
        return { ...node, data: text.slice(0, edit.from) + edit.text + text.slice(edit.to) };
      }
      if (edit.type === "attributes") {
        if (node.nodeType !== 1) throw new Error("Rich attribute edit requires an element");
        return { ...node, attributes: edit.attributes };
      }
      if (node.nodeType !== 1 && node.nodeType !== 11)
        throw new Error("Rich child edit requires a container");
      range(edit.from, edit.to, node.childNodes.length);
      return {
        ...node,
        childNodes: [
          ...node.childNodes.slice(0, edit.from),
          ...edit.children,
          ...node.childNodes.slice(edit.to),
        ],
      };
    });
  const parsed = transaction.edits.length ? admitRichHtmlTree(root, options.policy) : state.current;
  const selection = selectionFor(parsed.root, transaction.selection, options);
  let treeSelection: RichTextTreeSelection | undefined;
  if (transaction.treeSelection) {
    const mapped = richSelectionOffsets(parsed.root, transaction.treeSelection, options.offsets);
    if (mapped.anchor !== selection.anchor || mapped.focus !== selection.focus)
      throw new Error("Rich structural selection does not match document offsets");
    const freezePoint = (point: RichTextTreePoint) =>
      Object.freeze({ path: Object.freeze([...point.path]), offset: point.offset });
    treeSelection = Object.freeze({
      anchor: freezePoint(transaction.treeSelection.anchor),
      focus: freezePoint(transaction.treeSelection.focus),
    });
  }

  if (parsed.html === state.current.html) {
    // Formatting or policy normalization with no semantic change must not turn
    // opening/selecting an existing file into a serialization-only write.
    return Object.freeze({
      ...state,
      revision: state.revision + 1,
      current: Object.freeze({ ...state.current, root: parsed.root, selection, treeSelection }),
    });
  }
  const current = Object.freeze({ ...parsed, source: parsed.html, selection, treeSelection });
  const entry = Object.freeze({
    id: state.revision + 1,
    label: transaction.label,
    before: state.current,
    after: current,
  });
  return Object.freeze({
    revision: state.revision + 1,
    current,
    undo: Object.freeze([...state.undo.slice(-99), entry]),
    redo: Object.freeze([]),
  });
}

/** Makes the last two steps one, which keeps the first one's name: Undo goes
 * back to before it, Redo to after the last. */
export function joinRichDocumentSteps(state: RichDocumentState): RichDocumentState {
  const first = state.undo.at(-2),
    last = state.undo.at(-1);
  if (!first || !last) return state;
  return Object.freeze({
    ...state,
    undo: Object.freeze([
      ...state.undo.slice(0, -2),
      Object.freeze({ ...first, after: last.after }),
    ]),
  });
}

/** Selection movement is not a document edit and never destroys redo. */
export function selectRichDocument(
  state: RichDocumentState,
  baseRevision: number,
  selection: EditingSelection,
  options: RichDocumentOptions,
  treeSelection?: RichTextTreeSelection,
) {
  return transactRichDocument(
    state,
    { baseRevision, label: "Selection", edits: [], selection, treeSelection },
    options,
  );
}
export function undoRichDocument(
  state: RichDocumentState,
  baseRevision: number,
): RichDocumentState {
  assertRevision(state, baseRevision);
  const entry = state.undo.at(-1);
  if (!entry) return state;
  return Object.freeze({
    revision: state.revision + 1,
    current: entry.before,
    undo: Object.freeze(state.undo.slice(0, -1)),
    redo: Object.freeze([...state.redo, entry]),
  });
}
export function redoRichDocument(
  state: RichDocumentState,
  baseRevision: number,
): RichDocumentState {
  assertRevision(state, baseRevision);
  const entry = state.redo.at(-1);
  if (!entry) return state;
  return Object.freeze({
    revision: state.revision + 1,
    current: entry.after,
    undo: Object.freeze([...state.undo, entry]),
    redo: Object.freeze(state.redo.slice(0, -1)),
  });
}

/** Programmatic replacement/paste through the same document history owner.
 * Keyboard block joining and provisional composition use separate commands.
 * HTML is admitted before insertion, so policy removal cannot invalidate the
 * computed insertion caret afterward. */
export function setRichEmbedLayout(
  state: RichDocumentState,
  command: {
    readonly range: { readonly from: number; readonly to: number };
    readonly layout: "left" | "right" | "inline";
  },
  options: RichDocumentOptions,
): RichDocumentState {
  const map = buildOffsetMap(state.current.root, options.offsets);
  const target = map.embeds.find((embed) => {
    const span = map.spanOf(embed.node);
    return span?.start === command.range.from && span.end === command.range.to;
  });
  if (!target) throw new Error("Rich layout requires an exact object span");
  const node = target.node as RichHtmlNode;
  const attributes = richEmbedLayoutAttributes(node.attributes, command.layout);
  if (attributes === node.attributes) return state;
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: "Wrap object",
      selection: state.current.selection,
      edits: [
        { type: "attributes", path: richTreePoint(state.current.root, node, 0).path, attributes },
      ],
    },
    options,
  );
}

/** Replace one recognized atomic object, preserving surrounding structure. */
export function replaceRichEmbed(
  state: RichDocumentState,
  command: {
    readonly range: { readonly from: number; readonly to: number };
    readonly html: string;
  },
  options: RichDocumentOptions,
): RichDocumentState {
  const map = buildOffsetMap(state.current.root, options.offsets);
  const target = map.embeds.find((embed) => {
    const span = map.spanOf(embed.node);
    return span?.start === command.range.from && span.end === command.range.to;
  });
  if (!target) throw new Error("Rich replacement requires an exact object span");
  const replacement = parseRichHtml(command.html, options.policy).root.childNodes.find(
    (node) => node.nodeType === 1,
  );
  if (!replacement) return state;
  if (!options.offsets?.isEmbed?.(replacement))
    throw new Error("Rich replacement is not an admitted object");
  const findTarget = (node: RichHtmlNode): RichHtmlNode | null => {
    if (Object.is(node, target.node)) return node;
    for (const child of node.childNodes) {
      const found = findTarget(child);
      if (found) return found;
    }
    return null;
  };
  const targetNode = findTarget(state.current.root);
  if (!targetNode) throw new Error("Rich object replacement target is outside the document");
  const point = richTreePoint(state.current.root, targetNode, 0);
  const index = point.path[point.path.length - 1];
  if (index === undefined) throw new Error("Rich object replacement has no parent path");
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: "Replace object",
      selection: state.current.selection,
      edits: [
        {
          type: "children",
          path: point.path.slice(0, -1),
          from: index,
          to: index + 1,
          children: [replacement],
        },
      ],
    },
    options,
  );
}

export function replaceRichDocument(
  state: RichDocumentState,
  command: {
    readonly baseRevision: number;
    readonly label: string;
    readonly range: { readonly from: number; readonly to: number };
    readonly caret?: RichTextTreePoint;
    readonly content:
      | { readonly type: "text" | "paste-text"; readonly text: string }
      | { readonly type: "html"; readonly html: string }
      | { readonly type: "inline-html"; readonly html: string };
  },
  options: RichDocumentOptions,
  caretMode: "range" | "inserted-text" = "range",
  emptyContent: "replace" | "ignore" = "replace",
  splitBlocks = false,
): RichDocumentState {
  assertRevision(state, command.baseRevision);
  const content = command.content;
  let nodes =
    content.type === "html" || content.type === "inline-html"
      ? parseRichHtml(content.html, options.policy).root.childNodes
      : content.type === "paste-text"
        ? richPasteNodes(content.text)
        : content.text
          ? [richTextLeaf(content.text)]
          : [];
  if (!nodes.length && emptyContent === "ignore") return state;
  // Each inserted object sits between zero-width spaces, so a caret has a
  // place on either side of it; text and links inserted beside it need none.
  if (content.type === "inline-html")
    nodes = nodes.flatMap((node) =>
      isRichEmbed(node) ? [richTextLeaf("\u200b"), node, richTextLeaf("\u200b")] : [node],
    );
  const point = command.caret
    ? {
        node: resolveRichTreePoint(state.current.root, command.caret),
        offset: command.caret.offset,
      }
    : undefined;
  const replaced = replaceRichRange(
    state.current.root,
    command.range,
    nodes,
    options.offsets,
    "start",
    point,
    caretMode === "inserted-text",
    splitBlocks,
  );
  let treeSelection: RichTextTreeSelection | undefined;
  let caret = replaced.caret;
  if (caretMode === "inserted-text") {
    if (content.type !== "text") throw new Error("Inserted text caret requires text content");
    const end = nodes[0] && replaced.placeOf(nodes[0], content.text.length);
    const point = end ? richTreePoint(replaced.root, end.node, end.offset) : command.caret;
    if (point) {
      treeSelection = { anchor: point, focus: point };
      caret = richSelectionOffsets(replaced.root, treeSelection, options.offsets).focus;
    }
  }
  return transactRichDocument(
    state,
    {
      baseRevision: command.baseRevision,
      label: command.label,
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: state.current.root.childNodes.length,
          children: replaced.root.childNodes,
        },
      ],
      selection: { anchor: caret, focus: caret },
      treeSelection,
    },
    options,
  );
}

/** Clipboard admission may remove every node; that must not delete the selection. */
/** Replace disjoint ranges from one source revision as a single undoable edit.
 * Work proceeds from the end so every position still addresses the captured
 * document. Intermediate immutable states are never published. */
export function replaceRichRanges(
  state: RichDocumentState,
  command: {
    readonly baseRevision: number;
    readonly ranges: readonly { readonly from: number; readonly to: number }[];
    readonly text: string;
  },
  options: RichDocumentOptions,
): RichDocumentState {
  assertRevision(state, command.baseRevision);
  if (!command.ranges.length) return state;
  const length = buildOffsetMap(state.current.root, options.offsets).length;
  const ranges = richReplacementRanges(command.ranges, length);
  let next = state;
  for (let i = ranges.length - 1; i >= 0; i--) {
    const replacement = ranges[i];
    if (!replacement) continue;
    next = replaceRichDocument(
      next,
      {
        baseRevision: next.revision,
        label: "Replace All",
        range: replacement,
        content: { type: "text", text: command.text },
      },
      options,
    );
  }
  return transactRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: "Replace All",
      edits: [
        {
          type: "children",
          path: [],
          from: 0,
          to: state.current.root.childNodes.length,
          children: next.current.root.childNodes,
        },
      ],
      selection: next.current.selection,
      ...(next.current.treeSelection ? { treeSelection: next.current.treeSelection } : {}),
    },
    options,
  );
}

export function pasteRichDocument(
  state: RichDocumentState,
  content: Parameters<typeof replaceRichDocument>[1]["content"],
  options: RichDocumentOptions,
  at?: { readonly from: number; readonly to: number },
): RichDocumentState {
  const selected = state.current.selection;
  const from = at?.from ?? Math.min(selected.anchor, selected.focus);
  const to = at?.to ?? Math.max(selected.anchor, selected.focus);
  // The caret's tree point places a collapsed paste exactly; it belongs to
  // the selection, so only a paste at the selection uses it.
  const atSelection =
    from === Math.min(selected.anchor, selected.focus) &&
    to === Math.max(selected.anchor, selected.focus);
  // Foreign HTML is said in the document's own vocabulary before it lands.
  const vocabulary = options.policy.vocabulary;
  if (content.type === "html" && vocabulary)
    content = {
      type: "html",
      html: normalizeRichPasteHtml(content.html, options.policy, vocabulary),
    };
  return replaceRichDocument(
    state,
    {
      baseRevision: state.revision,
      label: "Paste",
      range: { from, to },
      ...(from === to && atSelection && state.current.treeSelection
        ? { caret: state.current.treeSelection.focus }
        : {}),
      content,
    },
    options,
    "range",
    "ignore",
    true,
  );
}

/** Explicit mark command. Bold/italic enforce effective inherited font state;
 * decorations also handle resolved inline CSS, and script marks are semantic.
 * Toggle decisions and collapsed
 * typing overrides belong to the session owner. */
export function markRichDocument(
  state: RichDocumentState,
  command: {
    readonly baseRevision: number;
    readonly label: string;
    readonly range: { readonly from: number; readonly to: number };
    readonly mark: RichInlineMark;
    readonly enabled: boolean;
  },
  options: RichDocumentOptions,
): RichDocumentState {
  assertRevision(state, command.baseRevision);
  // An already satisfied font command must retain authored bytes and redo,
  // including noncanonical HTML and CSS weights that a redundant B would raise.
  if (
    (command.mark === "bold" || command.mark === "italic") &&
    enforceRichFontMark(
      state.current.root,
      command.range,
      command.mark,
      command.enabled,
      options.offsets,
    ) === state.current.root
  )
    return selectRichDocument(
      state,
      state.revision,
      state.current.selection,
      options,
      state.current.treeSelection,
    );
  let root = setRichInlineMark(
    state.current.root,
    command.range,
    command.mark,
    command.enabled,
    options.offsets,
  );
  if (command.mark === "bold" || command.mark === "italic")
    root = enforceRichFontMark(root, command.range, command.mark, command.enabled, options.offsets);
  if (root === state.current.root) return state;
  return transactRichDocument(
    state,
    {
      baseRevision: command.baseRevision,
      label: command.label,
      edits:
        root === state.current.root
          ? []
          : [
              {
                type: "children",
                path: [],
                from: 0,
                to: state.current.root.childNodes.length,
                children: root.childNodes,
              },
            ],
      selection: state.current.selection,
    },
    options,
  );
}
