import { requiredValue as checkedInvariant } from "../../required-value.ts";
import type { DesktopKeySample, DesktopPointerSample } from "../../desktop-input-routing.ts";

type NativeTextControl = HTMLInputElement | HTMLTextAreaElement;
const pointerSelections = new Map<number, { node: NativeTextControl; anchor: number }>();
const textContexts = new WeakMap<Document, CanvasRenderingContext2D>();
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const words = new Intl.Segmenter(undefined, { granularity: "word" });
type TextSnapshot = {
  value: string;
  start: number;
  end: number;
  direction: "forward" | "backward" | "none";
};
const histories = new WeakMap<NativeTextControl, { undo: TextSnapshot[]; redo: TextSnapshot[] }>();
let remoteComposition: {
  node: NativeTextControl;
  before: TextSnapshot;
  start: number;
  end: number;
  expectedValue: string;
} | null = null;

function snapshot(node: NativeTextControl): TextSnapshot {
  return {
    value: node.value,
    start: node.selectionStart ?? node.value.length,
    end: node.selectionEnd ?? node.value.length,
    direction: node.selectionDirection ?? "none",
  };
}

function history(node: NativeTextControl): { undo: TextSnapshot[]; redo: TextSnapshot[] } {
  let current = histories.get(node);
  if (!current) {
    current = { undo: [], redo: [] };
    histories.set(node, current);
    const owned = current;
    node.addEventListener("input", () => {
      owned.undo.length = 0;
      owned.redo.length = 0;
    });
  }
  return current;
}

function recordRemoteEdit(node: NativeTextControl, before: TextSnapshot): void {
  const current = history(node);
  if (before.value === node.value) return;
  current.redo.length = 0;
  if (before.value.length > 65_536) {
    current.undo.length = 0;
    return;
  }
  current.undo.push(before);
  if (current.undo.length > 32) current.undo.shift();
}

function restoreRemoteEdit(node: NativeTextControl, redo: boolean): boolean {
  if (node.readOnly) return false;
  const current = history(node);
  const source = redo ? current.redo : current.undo;
  const destination = redo ? current.undo : current.redo;
  const next = source.pop();
  if (!next) return false;
  if (node.value.length <= 65_536) destination.push(snapshot(node));
  node.value = next.value;
  node.setSelectionRange(next.start, next.end, next.direction);
  return true;
}

export function remoteNativeTextInsert(node: NativeTextControl, value: string): boolean {
  if (!editableTextControl(node) || node.disabled || node.readOnly) return false;
  const composition = remoteComposition;
  if (composition?.node === node) {
    remoteComposition = null;
    if (node.value === composition.expectedValue) {
      node.setRangeText(value, composition.start, composition.end, "end");
      recordRemoteEdit(node, composition.before);
      return true;
    }
  }
  const before = snapshot(node);
  node.setRangeText(value, before.start, before.end, "end");
  recordRemoteEdit(node, before);
  return true;
}

/** Preview a remote IME composition without committing a toolkit input event. */
export function remoteNativeTextPreedit(
  node: NativeTextControl,
  value: string,
  cursor: number,
  length: number,
): boolean {
  if (!editableTextControl(node) || node.disabled || node.readOnly) return false;
  if (remoteComposition?.node !== node) cancelRemoteNativeTextComposition();
  const existing = remoteComposition;
  if (existing && node.value !== existing.expectedValue) remoteComposition = null;
  const current = remoteComposition;
  const before = current?.before ?? snapshot(node);
  const start = current?.start ?? before.start;
  const end = current?.end ?? before.end;
  node.setRangeText(value, start, end, "end");
  remoteComposition = {
    node,
    before,
    start,
    end: start + value.length,
    expectedValue: node.value,
  };
  node.setSelectionRange(start + cursor, start + cursor + length);
  return true;
}

export function cancelRemoteNativeTextComposition(): void {
  const current = remoteComposition;
  remoteComposition = null;
  if (!current || current.node.value !== current.expectedValue) return;
  current.node.value = current.before.value;
  current.node.setSelectionRange(
    current.before.start,
    current.before.end,
    current.before.direction,
  );
}

function editableTextControl(node: Element): node is NativeTextControl {
  return (
    node instanceof HTMLTextAreaElement ||
    (node instanceof HTMLInputElement &&
      ["text", "password", "search", "tel", "url", "email"].includes(node.type))
  );
}

function textOffsetAt(node: NativeTextControl, x: number, y: number): number {
  const style = getComputedStyle(node);
  const bounds = node.getBoundingClientRect();
  const left =
    x -
    bounds.left -
    parseFloat(style.borderLeftWidth || "0") -
    parseFloat(style.paddingLeft || "0") +
    node.scrollLeft;
  const top =
    y -
    bounds.top -
    parseFloat(style.borderTopWidth || "0") -
    parseFloat(style.paddingTop || "0") +
    node.scrollTop;
  let context = textContexts.get(node.ownerDocument);
  if (!context) {
    context = node.ownerDocument.createElement("canvas").getContext("2d") ?? undefined;
    if (context) textContexts.set(node.ownerDocument, context);
  }
  if (!context) return node.selectionStart ?? node.value.length;
  context.font = style.font;
  const value = node.value;
  let start = 0;
  let end = value.length;
  if (node instanceof HTMLTextAreaElement) {
    const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2 || 16;
    const line = Math.max(0, Math.floor(top / lineHeight));
    const lines = value.split("\n");
    const row = Math.min(line, lines.length - 1);
    for (let index = 0; index < row; index++)
      start += checkedInvariant(lines[index], "required lines[index]").length + 1;
    end = start + checkedInvariant(lines[row], "required lines[row]").length;
  }
  const text = value.slice(start, end);
  const width = context.measureText(text).width;
  const point = style.direction === "rtl" ? width - left : left;
  const offsets = [0];
  for (const segment of graphemes.segment(text))
    offsets.push(segment.index + segment.segment.length);
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (
      context.measureText(
        text.slice(0, checkedInvariant(offsets[middle], "required offsets[middle]")),
      ).width < point
    )
      low = middle + 1;
    else high = middle;
  }
  const right = checkedInvariant(offsets[low], "required offsets[low]");
  const leftOffset = checkedInvariant(
    offsets[Math.max(0, low - 1)],
    "required offsets[Math.max(0, low - 1)]",
  );
  const leftDistance = Math.abs(context.measureText(text.slice(0, leftOffset)).width - point);
  const rightDistance = Math.abs(context.measureText(text.slice(0, right)).width - point);
  return start + (leftDistance < rightDistance ? leftOffset : right);
}

/** Place the caret or extend a selection without inventing browser pointer events. */
export function remoteNativeTextPointer(node: Element, sample: DesktopPointerSample): boolean {
  const id = sample.pointerId ?? 1;
  if (sample.type === "cancel") {
    const owned = pointerSelections.get(id)?.node === node;
    pointerSelections.delete(id);
    return owned;
  }
  if (!editableTextControl(node) || node.disabled) return false;
  if (sample.type === "down") {
    if ((sample.button ?? 0) !== 0) return false;
    node.focus({ preventScroll: true });
    const point = textOffsetAt(node, sample.x, sample.y);
    const anchor = sample.modifiers?.shift ? (node.selectionStart ?? point) : point;
    pointerSelections.set(id, { node, anchor });
    node.setSelectionRange(
      Math.min(anchor, point),
      Math.max(anchor, point),
      point < anchor ? "backward" : "forward",
    );
    return true;
  }
  const held = pointerSelections.get(id);
  if (!held || held.node !== node) return false;
  const point = textOffsetAt(node, sample.x, sample.y);
  node.setSelectionRange(
    Math.min(held.anchor, point),
    Math.max(held.anchor, point),
    point < held.anchor ? "backward" : "forward",
  );
  if (sample.type === "up") pointerSelections.delete(id);
  return true;
}

export function cancelRemoteNativeTextPointers(): void {
  pointerSelections.clear();
}

function boundary(value: string, position: number, direction: -1 | 1): number {
  const segments = graphemes.segment(value);
  let previous = 0;
  for (const segment of segments) {
    if (direction < 0 && segment.index >= position) return previous;
    if (direction > 0 && segment.index > position) return segment.index;
    previous = segment.index;
  }
  return direction < 0 ? previous : value.length;
}

function wordBoundary(value: string, position: number, direction: -1 | 1): number {
  const segments = words.segment(value);
  if (direction > 0) {
    for (const segment of segments) {
      const end = segment.index + segment.segment.length;
      if (segment.isWordLike && end > position) return end;
    }
    return value.length;
  }
  let previous = 0;
  for (const segment of segments) {
    if (segment.index >= position) break;
    if (segment.isWordLike) previous = segment.index;
  }
  return previous;
}

function lineBoundary(value: string, position: number, direction: -1 | 1): number {
  if (direction < 0) return value.lastIndexOf("\n", position - 1) + 1;
  const end = value.indexOf("\n", position);
  return end < 0 ? value.length : end;
}

/** Realize browser-native text defaults for an admitted remote key. No
 * synthetic KeyboardEvent or clipboard read crosses this boundary. */
export function remoteNativeTextKey(node: NativeTextControl, sample: DesktopKeySample): boolean {
  if (sample.kind !== "down" || sample.composing || node.disabled) return false;
  if (!editableTextControl(node)) return false;
  const value = node.value;
  const start = node.selectionStart ?? value.length;
  const end = node.selectionEnd ?? start;
  const backward = node.selectionDirection === "backward";
  const anchor = backward ? end : start;
  const focus = backward ? start : end;
  const { shift, ctrl, meta, alt } = sample.modifiers;
  const shortcut = ctrl || meta;
  const select = (position: number) => {
    if (!shift) node.setSelectionRange(position, position);
    else
      node.setSelectionRange(
        Math.min(anchor, position),
        Math.max(anchor, position),
        position < anchor ? "backward" : "forward",
      );
  };
  const edit = (from: number, to: number, text = "") => {
    if (node.readOnly) return false;
    const before = snapshot(node);
    node.setRangeText(text, from, to, "end");
    recordRemoteEdit(node, before);
    return true;
  };

  if (shortcut && !alt && sample.key.toLowerCase() === "z") return restoreRemoteEdit(node, shift);
  if (ctrl && !meta && !alt && !shift && sample.key.toLowerCase() === "y")
    return restoreRemoteEdit(node, true);

  if (shortcut && !alt && sample.key.toLowerCase() === "a") {
    node.select();
    return true;
  }
  if (sample.key === "ArrowLeft" || sample.key === "ArrowRight") {
    const direction = sample.key === "ArrowLeft" ? -1 : 1;
    if (!shift && start !== end) select(direction < 0 ? start : end);
    else if (meta && node instanceof HTMLTextAreaElement)
      select(lineBoundary(value, focus, direction));
    else
      select(
        shortcut || alt ? wordBoundary(value, focus, direction) : boundary(value, focus, direction),
      );
    return true;
  }
  if (sample.key === "Home" || sample.key === "End") {
    const direction = sample.key === "Home" ? -1 : 1;
    select(shortcut ? (direction < 0 ? 0 : value.length) : lineBoundary(value, focus, direction));
    return true;
  }
  if ((sample.key === "Backspace" || sample.key === "Delete") && !alt) {
    if (start !== end) return edit(start, end);
    const direction = sample.key === "Backspace" ? -1 : 1;
    const next = shortcut
      ? wordBoundary(value, focus, direction)
      : boundary(value, focus, direction);
    return edit(Math.min(focus, next), Math.max(focus, next));
  }
  if (sample.key === "Enter" && node instanceof HTMLTextAreaElement && !shortcut && !alt)
    return edit(start, end, "\n");
  return false;
}
