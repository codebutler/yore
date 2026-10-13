// A Slide text object's styled stretches, as the toolkit's runs (what a
// `Text` shows) and as a styled document (what a `RichTextEditor` edits).
// Pure and headless: bun-tested in slide-text.test.ts.

import { Run, run } from "../styled-text.ts";
import type { Block, StyledDocument } from "../styled-document.ts";
import { resolveRun } from "./run-access.ts";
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

/** The stretches as one run a `Text` shows (newlines kept). */
export function slideTextContent(runs: readonly SlideTextRun[]): Run {
  return new Run(...runs.map(styled));
}

/** The stretches as a document of paragraphs, one per line. */
export function slideTextDocument(runs: readonly SlideTextRun[]): StyledDocument {
  const lines: SlideTextRun[][] = [[]];
  for (const stretch of runs) {
    stretch.text.split("\n").forEach((piece, index) => {
      if (index) lines.push([]);
      if (piece) lines[lines.length - 1].push({ ...stretch, text: piece });
    });
  }
  return {
    blocks: lines.map((line) => ({ kind: "paragraph", text: new Run(...line.map(styled)) })),
  };
}

function blockRuns(block: Block): Run[] {
  switch (block.kind) {
    case "paragraph":
    case "heading":
      return [block.text];
    case "quote":
      return block.blocks.flatMap(blockRuns);
    case "list":
      return block.items.flatMap((item) => item.blocks.flatMap(blockRuns));
    case "code":
      return [run(block.code)];
    default:
      return [];
  }
}

function sameStyle(a: SlideTextRun, b: SlideTextRun): boolean {
  return !!a.bold === !!b.bold && !!a.italic === !!b.italic && !!a.underline === !!b.underline;
}

/** A document's text back as stretches: lines joined by newlines, bold,
 *  italic and underline kept, every other style dropped. */
export function slideDocumentRuns(document: StyledDocument): SlideTextRun[] {
  const out: SlideTextRun[] = [];
  const push = (stretch: SlideTextRun) => {
    if (!stretch.text) return;
    const last = out[out.length - 1];
    if (last && sameStyle(last, stretch))
      out[out.length - 1] = { ...last, text: last.text + stretch.text };
    else out.push(stretch);
  };
  document.blocks.flatMap(blockRuns).forEach((line, index) => {
    if (index) push({ text: "\n" });
    const { text, segments } = resolveRun(line);
    let at = 0;
    const plain = (end: number) => push({ text: text.slice(at, end) });
    for (const segment of segments) {
      plain(segment.start);
      const format = segment.format;
      const bold =
        format.weight === "bold" || (typeof format.weight === "number" && format.weight >= 600);
      const italic = format.italic === true || format.fontStyle === "italic";
      push({
        text: text.slice(segment.start, segment.end),
        ...(bold ? { bold: true } : {}),
        ...(italic ? { italic: true } : {}),
        ...(format.underline ? { underline: true } : {}),
      });
      at = segment.end;
    }
    plain(text.length);
  });
  while (out.length && out[out.length - 1].text.endsWith("\n")) {
    const last = out[out.length - 1];
    const text = last.text.replace(/\n+$/, "");
    if (text) out[out.length - 1] = { ...last, text };
    else out.pop();
  }
  return out;
}
