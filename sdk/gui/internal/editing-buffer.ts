import { requiredValue } from "./invariant.ts";
import {
  EditorState,
  EditorSelection,
  ChangeSet,
} from "../../../vendor/editor-state/editor-state.mjs";
import type { Transaction, TransactionSpec } from "@codemirror/state";
import { validEditingBidi, type EditingSelection } from "./editing-session-contract.ts";
import { itemAt } from "../../std/array.ts";
import {
  LONG_LINE_UNITS,
  LONG_LINES_LIMIT_UNITS,
  longLineUnits,
  mostLaidOut,
} from "../../std/long-lines.ts";

const selectionRange = (range: EditingSelection) => {
  if (!validEditingBidi(range.bidi)) throw new Error("Invalid editing bidi affinity");
  return EditorSelection.range(
    range.anchor,
    range.focus,
    undefined,
    range.bidi?.level,
    range.anchor === range.focus ? range.bidi?.association : undefined,
  );
};
const editingSelection = (range: ReturnType<typeof EditorSelection.range>): EditingSelection => ({
  anchor: range.anchor,
  focus: range.head,
  ...(range.bidiLevel === null
    ? {}
    : { bidi: { level: range.bidiLevel, association: range.assoc } }),
});
const sameSelections = (a: EditorSelection, b: EditorSelection): boolean =>
  a.eq(b, true) && a.ranges.every((range, index) => range.bidiLevel === b.ranges[index]?.bidiLevel);

interface SelectionHistory {
  undo: EditorSelection[];
  redo: EditorSelection[];
}

interface HistoryStep {
  readonly id: number;
  readonly label: string;
  readonly forward: ChangeSet;
  readonly inverse: ChangeSet;
  before: EditorSelection;
  after: EditorSelection;
  bytes: number;
  selections: EditorSelection[];
  selectionOverride: boolean;
}

// These bound retained history, not document size. An edit larger than the
// payload budget is still applied but forms an undo barrier.
const HISTORY_BYTES = 8 * 1024 * 1024;
const HISTORY_STEPS = 256;
/** What follows a step of the same kind and name within this time is part of
 *  it: what the user types, and one text after the other that the program shows
 *  under a name it gave. */
const GROUP_MS = { typing: 500, replacement: 10_000 };
type Group = keyof typeof GROUP_MS;

/** An edit the buffer did not make: it would leave lines too long to lay out. */
export class LinesTooLong extends Error {
  override readonly name = "LinesTooLong";
}

/** Shared text/selection transaction store. The vendor supplies persistent text
 * trees and change mapping only: no EditorView, DOM, CSS or host input policy.
 * History retains changed text, never a pair of whole-document snapshots. */
/** A buffer's undo/redo history and selection, kept while its editor moves
 *  (`EditingBuffer.carry` / `adopt`). Opaque outside this module. */
export interface EditingBufferCarry {
  readonly document: string;
  readonly selection: EditorSelection;
  readonly undo: readonly HistoryStep[];
  readonly redo: readonly HistoryStep[];
  readonly bytes: number;
  readonly selections: SelectionHistory;
  readonly nextId: number;
}

export class EditingBuffer {
  collaborative = false;
  /** Whether an edit that leaves lines too long to lay out throws
   *  `LinesTooLong`, with nothing changed. */
  limitLines = false;
  onChange: ((edits: readonly { from: number; to: number; text: string }[]) => void) | null = null;
  onMap: ((map: (offset: number, association?: -1 | 1) => number) => void) | null = null;
  #state: EditorState;
  #document: string | null = null;
  #undo: HistoryStep[] = [];
  #redo: HistoryStep[] = [];
  #bytes = 0;
  #selections: SelectionHistory = { undo: [], redo: [] };
  #nextId = 0;
  #group: { readonly time: number; readonly of: Group } | null = null;
  #selectionGroup: { time: number; event: string } | null = null;
  readonly #now: () => number;

  constructor(document: string, now: () => number = () => performance.now()) {
    this.#now = now;
    this.#state = EditorState.create({
      doc: document,
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        EditorState.lineSeparator.of("\n"),
      ],
    });
  }

  get document(): string {
    return (this.#document ??= this.#state.doc.toString());
  }
  get selection(): EditingSelection {
    return editingSelection(this.#state.selection.main);
  }
  get selections(): readonly EditingSelection[] {
    return this.#state.selection.ranges.map(editingSelection);
  }
  get lineCount(): number {
    return this.#state.doc.lines;
  }

  positionAt(offset: number): { line: number; col: number } {
    const at = Math.max(0, Math.min(this.#state.doc.length, offset));
    const line = this.#state.doc.lineAt(at);
    return { line: line.number, col: at - line.from + 1 };
  }

  offsetAt(line: number, col: number): number {
    const doc = this.#state.doc;
    const row = doc.line(Math.max(1, Math.min(doc.lines, line)));
    // LF indexes the tree. A CR before LF remains a document byte, but is not
    // a reachable text column when resolving a line/column command.
    const length = row.length - (row.number < doc.lines && row.text.endsWith("\r") ? 1 : 0);
    return row.from + Math.max(0, Math.min(length, col - 1));
  }

  wordAt(offset: number): { from: number; to: number } | null {
    const word = this.#state.wordAt(offset);
    return word ? { from: word.from, to: word.to } : null;
  }
  get primarySelection(): number {
    return this.#state.selection.mainIndex;
  }
  get history() {
    const label = ({ id, label }: HistoryStep) => ({ id, label });
    return { undo: this.#undo.map(label), redo: [...this.#redo].reverse().map(label) };
  }
  get canUndo(): boolean {
    return this.#undo.length > 0;
  }
  get canRedo(): boolean {
    return this.#redo.length > 0;
  }

  breakGroup(): void {
    this.#group = null;
    this.#selectionGroup = null;
  }

  /** The history and selection, for a buffer that replaces this one over
   *  the same document (its editor moved to another group or window). */
  carry(): EditingBufferCarry {
    return {
      document: this.document,
      selection: this.#state.selection,
      undo: [...this.#undo],
      redo: [...this.#redo],
      bytes: this.#bytes,
      selections: { undo: [...this.#selections.undo], redo: [...this.#selections.redo] },
      nextId: this.#nextId,
    };
  }

  /** Take over a carried history; false (and nothing changes) unless this
   *  buffer holds the same document, which the history's steps are made of. */
  adopt(carry: EditingBufferCarry): boolean {
    if (carry.document !== this.document) return false;
    this.#state = this.#state.update({ selection: carry.selection }).state;
    this.#undo = [...carry.undo];
    this.#redo = [...carry.redo];
    this.#bytes = carry.bytes;
    this.#selections = { undo: [...carry.selections.undo], redo: [...carry.selections.redo] };
    this.#nextId = carry.nextId;
    this.breakGroup();
    return true;
  }

  clearHistory(): void {
    this.#undo = [];
    this.#redo = [];
    this.#bytes = 0;
    this.#selections = { undo: [], redo: [] };
    this.breakGroup();
  }

  remote(edits: readonly { from: number; to: number; text: string }[]): void {
    const transaction = this.#state.update({
      changes: edits.map((e) => ({ from: e.from, to: e.to, insert: e.text })),
    });
    this.#state = transaction.state;
    this.#mapSelections(transaction.changes);
    this.#document = null;
    this.onMap?.((offset, association = 1) => transaction.changes.mapPos(offset, association));
  }

  #notify(changes: ChangeSet): void {
    if (!this.onChange) return;
    const edits: { from: number; to: number; text: string }[] = [];
    changes.iterChanges((from, to, _a, _b, text) =>
      edits.push({ from, to, text: text.toString() }),
    );
    this.onChange(edits);
  }

  select(
    ranges: readonly EditingSelection[],
    primary = 0,
    event: "keyboard" | "pointer" | null = null,
  ): void {
    if (!ranges.length || !Number.isInteger(primary) || primary < 0 || primary >= ranges.length)
      throw new Error("Invalid editing selection set");
    const clamp = (value: number) => {
      if (!Number.isInteger(value)) throw new Error("Invalid editing selection");
      return Math.max(0, Math.min(this.#state.doc.length, value));
    };
    const previous = this.#state.selection;
    this.#state = this.#state.update({
      selection: EditorSelection.create(
        ranges.map((r) => selectionRange({ ...r, anchor: clamp(r.anchor), focus: clamp(r.focus) })),
        primary,
      ),
    }).state;
    if (!sameSelections(previous, this.#state.selection)) this.#recordSelection(previous, event);
    // (What the program shows does not depend on where the user is.)
    if (this.#group?.of === "typing") this.#group = null;
  }

  #selectionBranch(direction: "undo" | "redo"): EditorSelection[] {
    return (
      (direction === "undo" ? this.#undo : this.#redo).at(-1)?.selections ??
      this.#selections[direction]
    );
  }

  #pushSelection(direction: "undo" | "redo", selection: EditorSelection): void {
    const branch = this.#selectionBranch(direction);
    if (
      branch.length &&
      sameSelections(
        requiredValue(branch.at(-1), "editing-buffer.ts: expected branch.at(-1)"),
        selection,
      )
    )
      return;
    branch.push(selection);
    if (branch.length > 32) branch.shift();
  }

  #recordSelection(selection: EditorSelection, event: string | null = null): void {
    const last = this.#selectionBranch("undo").at(-1);
    const now = this.#now();
    const group = this.#selectionGroup;
    // A burst is measured from its first movement, not extended indefinitely
    // by key repeat. Switching between carets and ranges starts another step.
    if (
      event &&
      group?.event === event &&
      now - group.time < TYPING_GROUP_MS &&
      last &&
      last.ranges.length === selection.ranges.length &&
      last.ranges.every((range, index) => range.empty === selection.ranges[index]?.empty)
    )
      return;
    this.#selectionGroup = event ? { time: now, event } : null;
    this.#pushSelection("undo", selection);
    this.#trimHistory();
  }

  #mapSelections(changes: ChangeSet): void {
    this.#selections.undo = this.#selections.undo.map((s) => s.map(changes));
    this.#selections.redo = this.#selections.redo.map((s) => s.map(changes));
  }

  replaySelection(direction: "undo" | "redo"): boolean {
    const selection = this.#selectionBranch(direction).pop();
    if (!selection) return false;
    this.#pushSelection(direction === "undo" ? "redo" : "undo", this.#state.selection);
    this.#state = this.#state.update({ selection }).state;
    this.breakGroup();
    this.#trimHistory();
    return true;
  }

  #trimHistory(): void {
    const retainedSelections = () => {
      let bytes = 0;
      const branches = [
        this.#selections.undo,
        this.#selections.redo,
        ...this.#undo.map((s) => s.selections),
        ...this.#redo.map((s) => s.selections),
      ];
      for (const branch of branches)
        for (const selection of branch) bytes += 32 + selection.ranges.length * 16;
      return bytes;
    };
    while (
      this.#undo.length > HISTORY_STEPS ||
      this.#bytes + retainedSelections() > HISTORY_BYTES
    ) {
      const step = this.#undo.shift() ?? this.#redo.shift();
      if (step) {
        this.#bytes -= step.bytes;
        // Removing an old document event also removes selections before it.
        this.#selections = { undo: [], redo: [] };
      } else if (this.#selections.undo.length) this.#selections.undo.shift();
      else if (this.#selections.redo.length) this.#selections.redo.shift();
      else break;
    }
  }

  replace(text: string, label: string, typing = false): void {
    this.#commit(this.#state.replaceSelection(text), label, typing ? "typing" : null);
  }

  replaceEach(text: (range: EditingSelection) => string, label: string): void {
    this.#commit(
      this.#state.changeByRange((range) => {
        const insert = text({ anchor: range.anchor, focus: range.head });
        return {
          changes: { from: range.from, to: range.to, insert },
          range: EditorSelection.cursor(range.from + insert.length),
        };
      }),
      label,
    );
  }

  /** Each result uses document coordinates after its own edit. The persistent
   * buffer maps those selections across the other ranges in one transaction. */
  transformSelections(
    transform: (range: EditingSelection) => {
      edit?: { from: number; to: number; text: string };
      selection: EditingSelection;
    },
    label: string,
  ): void {
    this.#commit(
      this.#state.changeByRange((range) => {
        const result = transform({ anchor: range.anchor, focus: range.head });
        return {
          changes: result.edit
            ? { from: result.edit.from, to: result.edit.to, insert: result.edit.text }
            : [],
          range: EditorSelection.range(result.selection.anchor, result.selection.focus),
        };
      }),
      label,
    );
  }

  edit(
    edits: readonly { from: number; to: number; text: string }[],
    label: string,
    selection?: EditingSelection | { ranges: readonly EditingSelection[]; primary: number },
    group: Group | null = null,
  ): void {
    const sorted = [...edits].sort((a, b) => a.from - b.from || a.to - b.to);
    let end = -1;
    for (const e of sorted) {
      if (
        !Number.isInteger(e.from) ||
        !Number.isInteger(e.to) ||
        e.from < 0 ||
        e.to < e.from ||
        e.to > this.#state.doc.length ||
        e.from < end
      )
        throw new Error("Invalid or overlapping editing changes");
      end = e.to;
    }
    this.#commit(
      {
        changes: sorted.map((e) => ({ from: e.from, to: e.to, insert: e.text })),
        ...(selection
          ? {
              selection:
                "ranges" in selection
                  ? EditorSelection.create(selection.ranges.map(selectionRange), selection.primary)
                  : EditorSelection.create([selectionRange(selection)]),
            }
          : {}),
      },
      label,
      group,
    );
  }

  #leavesLinesTooLong({ changes, newDoc }: Transaction): boolean {
    if (changes.empty || mostLaidOut(newDoc.length) <= LONG_LINES_LIMIT_UNITS) return false;
    // Typing in a large file of ordinary lines reads only the lines it changes.
    const changed: { from: number; to: number }[] = [];
    changes.iterChangedRanges((_from, _to, from, to) => changed.push({ from, to }));
    const long = changed.some(({ from, to }) => {
      const lines = newDoc.iterLines(newDoc.lineAt(from).number, newDoc.lineAt(to).number + 1);
      for (const line of lines) if (mostLaidOut(line.length) >= LONG_LINE_UNITS) return true;
      return false;
    });
    if (!long) return false;
    const units = longLineUnits(newDoc.toString());
    // One that already holds such lines can still be made shorter.
    return units > LONG_LINES_LIMIT_UNITS && units > longLineUnits(this.document);
  }

  #commit(spec: TransactionSpec, label: string, group: Group | null = null): void {
    const previous = this.#state;
    const transaction = previous.update(spec);
    if (this.limitLines && this.#leavesLinesTooLong(transaction)) throw new LinesTooLong();
    this.#state = transaction.state;
    if (!transaction.docChanged) {
      if (!sameSelections(previous.selection, this.#state.selection))
        this.#recordSelection(previous.selection);
      return;
    }
    this.#document = null;
    this.#selectionGroup = null;
    this.onMap?.((offset, association = 1) => transaction.changes.mapPos(offset, association));
    if (this.collaborative) {
      this.#mapSelections(transaction.changes);
      this.#notify(transaction.changes);
      return;
    }
    const now = this.#now();
    const last = this.#undo.at(-1);
    const join =
      group !== null &&
      this.#group?.of === group &&
      now - this.#group.time <= GROUP_MS[group] &&
      last?.label === label &&
      (group === "replacement" || sameSelections(last.after, previous.selection));
    let forward = transaction.changes;
    let inverse = forward.invert(previous.doc);
    if (join) {
      forward = last.forward.compose(forward);
      inverse = inverse.compose(last.inverse);
      this.#undo.pop();
      this.#bytes -= last.bytes;
    }
    for (const step of this.#redo) this.#bytes -= step.bytes;
    this.#redo = [];
    this.#selections.redo = [];
    let bytes = 0;
    for (const changes of [forward, inverse])
      changes.iterChanges((_a, _b, _c, _d, inserted) => {
        bytes += inserted.length * 2 + 64;
      });
    const before = join ? last.before : previous.selection;
    bytes += (before.ranges.length + this.#state.selection.ranges.length) * 16;
    this.#undo.push({
      id: join ? last.id : ++this.#nextId,
      label,
      forward,
      inverse,
      before,
      after: this.#state.selection,
      bytes,
      selections: [],
      selectionOverride: false,
    });
    this.#bytes += bytes;
    this.#trimHistory();
    this.#group = group && { time: now, of: group };
    this.#notify(transaction.changes);
  }

  replay(direction: "undo" | "redo"): void {
    const source = direction === "undo" ? this.#undo : this.#redo;
    const target = direction === "undo" ? this.#redo : this.#undo;
    const step = source.pop();
    if (step) {
      const oldRanges = step.before.ranges.length + step.after.ranges.length;
      const retained = itemAt(step.selections, 0);
      const opposite = direction === "undo" ? step.after : step.before;
      // Explicit post-edit selections (including browser reconciliation) are
      // part of the transaction. Only a skipped selection-history step changes
      // that pair; subsequent replay maps the replacement pair through edits.
      if (retained && !sameSelections(retained, opposite)) step.selectionOverride = true;
      if (direction === "undo")
        step.after =
          retained ?? (step.selectionOverride ? step.before.map(step.forward, 1) : step.after);
      else
        step.before =
          retained ?? (step.selectionOverride ? step.after.map(step.inverse, 1) : step.before);
      const selectionBytes =
        (step.before.ranges.length + step.after.ranges.length - oldRanges) * 16;
      step.bytes += selectionBytes;
      this.#bytes += selectionBytes;
      step.selections = [];
      this.#state = this.#state.update({
        changes: direction === "undo" ? step.inverse : step.forward,
        selection: direction === "undo" ? step.before : step.after,
      }).state;
      this.#document = null;
      const changes = direction === "undo" ? step.inverse : step.forward;
      this.onMap?.((offset, association = 1) => changes.mapPos(offset, association));
      target.push(step);
      this.#trimHistory();
    }
    if (step) this.breakGroup();
    else this.#group = null;
  }
}
