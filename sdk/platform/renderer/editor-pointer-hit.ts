import type { EditingPointerRun } from "./editing-contract.ts";
import type { EditingSelection } from "../../gui/internal/editing-session-contract.ts";

type Caret = { readonly left: number; readonly top: number; readonly bottom: number };

/** Search monotone geometry inside shared directional runs, retaining the side
 * that was measured. Hosts provide geometry and grapheme snapping, not bidi rules. */
export function editorPointerHit(
  runs: readonly EditingPointerRun[],
  x: number,
  y: number,
  caret: (offset: number, association: -1 | 1) => Caret,
  snap: (offset: number) => readonly number[],
): { offset: number; bidi: NonNullable<EditingSelection["bidi"]> } {
  let best: {
    offset: number;
    run: EditingPointerRun;
    association: -1 | 1;
    vertical: number;
    horizontal: number;
  } | null = null;
  const measure = (offset: number, run: EditingPointerRun, association: -1 | 1) => {
    const rect = caret(offset, association);
    const vertical = Math.max(rect.top - y, y - rect.bottom, 0);
    const horizontal = Math.abs(rect.left - x);
    if (
      !best ||
      vertical < best.vertical ||
      (vertical === best.vertical && horizontal < best.horizontal)
    )
      best = { offset, run, association, vertical, horizontal };
    return rect;
  };
  const visit = (offset: number, run: EditingPointerRun) => {
    return measure(offset, run, offset === run.to ? -1 : 1);
  };
  for (const run of runs) {
    visit(run.from, run);
    visit(run.to, run);
    let low = run.from,
      high = run.to;
    let nextRow: number | null = null;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const rect = visit(middle, run);
      if (rect.bottom < y) low = middle + 1;
      else if (rect.top > y) {
        nextRow = middle;
        high = middle - 1;
      } else if (rect.left < x !== (run.level % 2 === 1)) low = middle + 1;
      else high = middle - 1;
    }
    // Only the first candidate below the pointer can also end its row. Avoid
    // measuring the second affinity at every binary-search step on long lines.
    if (nextRow !== null && nextRow > run.from && nextRow < run.to) measure(nextRow, run, -1);
  }
  if (!best) throw new Error("Pointer hit requires a directional run");
  // TypeScript cannot see assignments made by visit's closure.
  const found = best as { offset: number; run: EditingPointerRun };
  best = null;
  for (const offset of snap(found.offset))
    if (offset >= found.run.from && offset <= found.run.to) {
      const rect = visit(offset, found.run);
      if (rect.top > y && offset > found.run.from && offset < found.run.to)
        measure(offset, found.run, -1);
    }
  if (!best) throw new Error("Pointer hit has no grapheme boundary");
  const snapped = best as { offset: number; run: EditingPointerRun; association: -1 | 1 };
  return {
    offset: snapped.offset,
    bidi: { level: snapped.run.level, association: snapped.association },
  };
}
