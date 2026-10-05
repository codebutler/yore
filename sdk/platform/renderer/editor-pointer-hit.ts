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
    vertical: number;
    horizontal: number;
  } | null = null;
  const visit = (offset: number, run: EditingPointerRun) => {
    const rect = caret(offset, offset === run.to ? -1 : 1);
    const vertical = Math.max(rect.top - y, y - rect.bottom, 0);
    const horizontal = Math.abs(rect.left - x);
    if (
      !best ||
      vertical < best.vertical ||
      (vertical === best.vertical && horizontal < best.horizontal)
    )
      best = { offset, run, vertical, horizontal };
    return rect;
  };
  for (const run of runs) {
    visit(run.from, run);
    visit(run.to, run);
    let low = run.from,
      high = run.to;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const rect = visit(middle, run);
      if (rect.bottom < y) low = middle + 1;
      else if (rect.top > y) high = middle - 1;
      else if (rect.left < x !== (run.level % 2 === 1)) low = middle + 1;
      else high = middle - 1;
    }
  }
  if (!best) throw new Error("Pointer hit requires a directional run");
  // TypeScript cannot see assignments made by visit's closure.
  const found = best as { offset: number; run: EditingPointerRun };
  best = null;
  for (const offset of snap(found.offset))
    if (offset >= found.run.from && offset <= found.run.to) visit(offset, found.run);
  if (!best) throw new Error("Pointer hit has no grapheme boundary");
  const snapped = best as { offset: number; run: EditingPointerRun };
  return {
    offset: snapped.offset,
    bidi: { level: snapped.run.level, association: snapped.offset === snapped.run.to ? -1 : 1 },
  };
}
