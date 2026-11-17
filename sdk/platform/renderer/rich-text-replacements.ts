import type { RichTextRange } from "./rich-text-contract.ts";

/** Copy and validate ranges in their original document's offset space. */
export function richReplacementRanges(values: readonly RichTextRange[], length: number) {
  const ranges = values
    .map((value) => ({ ...value }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  for (let i = 0; i < ranges.length; i++) {
    const value = ranges[i];
    if (!value) throw new RangeError(`Rich replacement range ${String(i)} is missing`);
    if (
      !Number.isInteger(value.from) ||
      !Number.isInteger(value.to) ||
      value.from < 0 ||
      value.to < value.from ||
      value.to > length
    )
      throw new Error("Rich replacement range is outside document offsets");
    if (i) {
      const previous = ranges[i - 1];
      if (!previous) throw new RangeError(`Rich replacement range ${String(i - 1)} is missing`);
      if (value.from < previous.to || value.from === previous.from)
        throw new Error("Rich replacement ranges overlap");
    }
  }
  return ranges;
}
