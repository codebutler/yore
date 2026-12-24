/** Admission of the raw structured-clone snapshot before GUI publication.
 * Check the whole declared surface without reparsing, cloning, rewriting, or
 * placing file-codec limits on a live document. */
import { isUnknownArray, itemAt } from "../../../std/array.ts";
import { validEditingBidi, validEditingState } from "../editing-session-contract.ts";
import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import type { RichTextTreeNode } from "../../../platform/renderer/rich-text-contract.ts";
import type { RichWorkerSnapshot } from "./worker-contract.ts";

export function workerRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const integer = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const number = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const optionalString = (value: unknown): boolean =>
  value === undefined || typeof value === "string";
const nullableBoolean = (value: unknown): boolean => value === null || typeof value === "boolean";
function strings(value: unknown): boolean {
  return workerRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}

/** Iterative traversal handles deeply nested live documents. An active path
 * rejects cycles; shared immutable subtrees are checked once and kept intact. */
function tree(value: unknown, checked: WeakSet<object>): value is RichTextTreeNode {
  const active = new WeakSet();
  const pending: { value: unknown; exit: boolean }[] = [{ value, exit: false }];
  while (pending.length) {
    const next = pending.pop();
    if (!next) throw new Error("Rich worker tree traversal lost its pending node");
    const node = next.value;
    if (!workerRecord(node)) return false;
    if (next.exit) {
      active.delete(node);
      checked.add(node);
      continue;
    }
    if (active.has(node)) return false;
    if (checked.has(node)) continue;
    if (
      !integer(node.nodeType) ||
      !(node.namespace === null || typeof node.namespace === "string") ||
      !optionalString(node.data) ||
      !optionalString(node.tagName) ||
      !strings(node.attributes) ||
      !isUnknownArray(node.childNodes) ||
      (node.attributeNamespaces !== undefined && !strings(node.attributeNamespaces))
    )
      return false;
    active.add(node);
    pending.push({ value: node, exit: true });
    if (node.templateContent !== undefined)
      pending.push({ value: node.templateContent, exit: false });
    for (let index = node.childNodes.length - 1; index >= 0; index--)
      pending.push({ value: node.childNodes[index], exit: false });
  }
  return true;
}
function selection(value: unknown): boolean {
  return (
    workerRecord(value) &&
    integer(value.anchor) &&
    integer(value.focus) &&
    validEditingBidi(value.bidi)
  );
}
function point(value: unknown): boolean {
  return (
    workerRecord(value) &&
    isUnknownArray(value.path) &&
    value.path.every(integer) &&
    integer(value.offset)
  );
}
function treeSelection(value: unknown, root: RichTextTreeNode): boolean {
  if (!workerRecord(value) || !point(value.anchor) || !point(value.focus)) return false;
  resolveRichTreePoint(root, value.anchor);
  resolveRichTreePoint(root, value.focus);
  return true;
}
function document(value: unknown, checked: WeakSet<object>): boolean {
  return (
    workerRecord(value) &&
    typeof value.html === "string" &&
    typeof value.source === "string" &&
    tree(value.root, checked) &&
    value.root.nodeType === 11 &&
    selection(value.selection) &&
    (value.treeSelection === undefined || treeSelection(value.treeSelection, value.root))
  );
}
function labels(value: unknown): value is readonly string[] {
  return (
    isUnknownArray(value) &&
    value.length <= 100 &&
    Array.from(value).every((label) => typeof label === "string")
  );
}
function historyStep(value: unknown): boolean {
  return workerRecord(value) && integer(value.id) && typeof value.label === "string";
}
function history(value: unknown): boolean {
  if (!workerRecord(value)) return false;
  return [value.undo, value.redo].every(
    (steps) => isUnknownArray(steps) && Array.from(steps).every(historyStep),
  );
}
const colorTokens = new Set([
  "accent",
  "background",
  "foreground",
  "warning",
  "success",
  "danger",
  "share",
]);
const surfaceTokens = new Set([
  "window",
  "button",
  "input",
  "scrollTrack",
  "start",
  "paper",
  "ink",
  "paperLine",
  "inherit",
]);
function color(value: unknown, active = new WeakSet()): boolean {
  if (!workerRecord(value) || active.has(value)) return false;
  active.add(value);
  try {
    if (typeof value.token === "string") {
      if (surfaceTokens.has(value.token)) return true;
      if (colorTokens.has(value.token) && number(value.opacity)) return true;
    }
    if (
      isUnknownArray(value.rgb) &&
      value.rgb.length === 3 &&
      Array.from(value.rgb).every(number) &&
      number(value.opacity)
    )
      return true;
    if (
      isUnknownArray(value.mix) &&
      value.mix.length === 2 &&
      number(value.ratio) &&
      color(itemAt(value.mix, 0), active) &&
      color(itemAt(value.mix, 1), active)
    )
      return true;
    return color(value.light, active) && color(value.dark, active);
  } finally {
    active.delete(value);
  }
}
function typingFont(value: unknown): boolean {
  return (
    workerRecord(value) &&
    [
      value.bold,
      value.italic,
      value.underline,
      value.strikeThrough,
      value.subscript,
      value.superscript,
    ].every((mark) => mark === undefined || typeof mark === "boolean") &&
    optionalString(value.family) &&
    (value.size === undefined || number(value.size)) &&
    (value.color === undefined || color(value.color))
  );
}

export function assertRichWorkerSnapshot(value: unknown): asserts value is RichWorkerSnapshot {
  if (!workerRecord(value) || !validEditingState(value.state))
    throw new Error("initial editing state is malformed");
  const checked = new WeakSet();
  if (value.selectionFragment !== undefined) {
    const fragment = value.selectionFragment;
    if (
      !workerRecord(fragment) ||
      fragment.revision !== value.state.revision ||
      typeof fragment.offsetText !== "string" ||
      !tree(fragment.root, checked) ||
      fragment.root.nodeType !== 11
    )
      throw new Error("Invalid rich worker selection fragment");
  }
  if (
    !workerRecord(value.scriptFormat) ||
    ![value.scriptFormat.subscript, value.scriptFormat.superscript].every(nullableBoolean) ||
    !workerRecord(value.decorationFormat) ||
    ![value.decorationFormat.underline, value.decorationFormat.strikeThrough].every(
      nullableBoolean,
    ) ||
    !workerRecord(value.fontFormat) ||
    ![value.fontFormat.bold, value.fontFormat.italic].every(nullableBoolean) ||
    !typingFont(value.typingFont)
  )
    throw new Error("Invalid rich worker font state");
  const paragraph = value.paragraphFormat;
  if (
    !workerRecord(paragraph) ||
    ![null, "P", "DIV", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6"].some(
      (tag) => tag === paragraph.tag,
    ) ||
    ![null, "left", "right", "center", "justify"].some(
      (alignment) => alignment === paragraph.alignment,
    )
  )
    throw new Error("Invalid rich worker paragraph state");
  if (
    value.link !== null &&
    (!workerRecord(value.link) ||
      typeof value.link.href !== "string" ||
      typeof value.link.text !== "string" ||
      !integer(value.link.from) ||
      !integer(value.link.to) ||
      value.link.to < value.link.from ||
      value.link.to > value.state.text.length)
  )
    throw new Error("Invalid rich worker link state");
  if (![null, "UL", "OL"].some((kind) => kind === value.listKind))
    throw new Error("Invalid rich worker list state");
  if (!document(value.current, checked) || !document(value.presentation, checked))
    throw new Error("Invalid rich worker document");
  // document() checks these records and their roots without changing identity.
  if (
    !workerRecord(value.presentation) ||
    !tree(value.presentation.root, checked) ||
    !treeSelection(value.selection, value.presentation.root) ||
    !integer(value.at) ||
    !workerRecord(value.current) ||
    !tree(value.current.root, checked) ||
    !treeSelection(value.currentSelection, value.current.root)
  )
    throw new Error("Invalid rich worker selection");
  if (
    !labels(value.undo) ||
    !labels(value.redo) ||
    !history(value.history) ||
    !(value.step === null || historyStep(value.step))
  )
    throw new Error("Invalid rich worker history");
}
