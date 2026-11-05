// A Slide text object's styled stretches, as the toolkit's runs a `Text`
// shows: a paragraph per line. (Editing them in place goes through the
// rich-text editor's HTML: sdk/platform/renderer/rich-text-stretches.ts.)
// Pure and headless; bun-tested in slide-text.test.ts.

import { Run, run } from "../styled-text.ts";
import type { SlideTextRun } from "./slide-document.ts";

/** A text object's stretches: its runs, or its plain text as one stretch. */
export function slideTextRuns(text: string, runs?: readonly SlideTextRun[]): SlideTextRun[] {
  return runs?.length ? runs.map((stretch) => ({ ...stretch })) : [{ text }];
}

function styled(stretch: SlideTextRun): Run {
  let value = run(stretch.text);
  if (stretch.bold) value = value.bold();
  if (stretch.italic) value = value.italic();
  if (stretch.underline) value = value.underline();
  return value;
}

/** The stretches as one styled run per line: a text object's paragraphs
 *  (a newline starts the next; spaces collapse, as they always did). */
export function slideTextLines(runs: readonly SlideTextRun[]): Run[] {
  const lines: SlideTextRun[][] = [[]];
  for (const stretch of runs)
    stretch.text.split("\n").forEach((piece, index) => {
      if (index) lines.push([]);
      if (piece) {
        const line = lines.at(-1);
        if (!line) throw new Error("Slide text line accumulator is empty");
        line.push({ ...stretch, text: piece });
      }
    });
  return lines.map((line) => new Run(...line.map(styled)));
}
