import { EditorSelection } from "../../../vendor/editor-state/editor-state.mjs";
import { computeOrder, Direction, moveVisually } from "../../../vendor/editor-bidi/editor-bidi.mjs";
import { validEditingBidi, type EditingSelection } from "./editing-session-contract.ts";

/** Immutable logical-line ordering. Construction belongs off-thread for large
 * lines. Offsets are relative to this line; null means its visual edge, so the
 * shared document owner can cross the actual line separator without rewriting it. */
export class EditorBidiLine {
  readonly #direction: Direction;
  readonly #order: ReturnType<typeof computeOrder>;
  readonly #line;

  constructor(
    readonly text: string,
    direction: "ltr" | "rtl" = "ltr",
  ) {
    this.#direction = direction === "ltr" ? Direction.LTR : Direction.RTL;
    this.#order = computeOrder(text, this.#direction, []);
    this.#line = { from: 0, to: text.length, number: 1, text, length: text.length };
  }

  move(selection: EditingSelection, right: boolean): EditingSelection | null {
    if (
      !Number.isInteger(selection.focus) ||
      selection.focus < 0 ||
      selection.focus > this.text.length ||
      !validEditingBidi(selection.bidi)
    )
      throw new Error("Invalid bidi navigation selection");
    const cursor = EditorSelection.cursor(
      selection.focus,
      selection.bidi?.association ?? 0,
      selection.bidi?.level,
    );
    const next = moveVisually(
      this.#line,
      this.#order,
      this.#direction,
      cursor,
      right === (this.#direction === Direction.LTR),
    );
    if (!next) return null;
    const bidiLevel = next.bidiLevel;
    if (bidiLevel === null) throw new Error("Bidi navigation result has no level");
    return {
      anchor: next.head,
      focus: next.head,
      bidi: { level: bidiLevel, association: next.assoc },
    };
  }

  /** Complete line coverage, in logical order, retaining directional levels. */
  runs(): EditingSelection[] {
    return this.#order
      .map((span) => ({
        anchor: span.from,
        focus: span.to,
        bidi: { level: span.level, association: 1 as const },
      }))
      .sort((a, b) => a.anchor - b.anchor);
  }

  /** Logical bounds of the run on the requested side of an insertion point. */
  runEdge(offset: number, end: boolean, association: -1 | 1): EditingSelection {
    if (!Number.isInteger(offset) || offset < 0 || offset > this.text.length)
      throw new Error("Invalid bidi run offset");
    const span =
      this.#order.find((span) =>
        association < 0
          ? span.from < offset && span.to >= offset
          : span.from <= offset && span.to > offset,
      ) ?? this.#order.find((span) => span.from <= offset && span.to >= offset);
    if (!span) return { anchor: offset, focus: offset, bidi: { level: 0, association } };
    const focus = end ? span.to : span.from;
    return { anchor: focus, focus, bidi: { level: span.level, association: end ? -1 : 1 } };
  }

  /** Physical edge of this logical line, retaining its run affinity. */
  edge(right: boolean): EditingSelection {
    const forward = right === (this.#direction === Direction.LTR);
    const span = this.#order[forward ? this.#order.length - 1 : 0];
    if (!span) {
      const offset = right ? this.text.length : 0;
      return { anchor: offset, focus: offset, bidi: { level: 0, association: right ? -1 : 1 } };
    }
    const rtl = span.level % 2 === 1;
    const offset = right !== rtl ? span.to : span.from;
    return {
      anchor: offset,
      focus: offset,
      bidi: { level: span.level, association: right !== rtl ? -1 : 1 },
    };
  }
}
