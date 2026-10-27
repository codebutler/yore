// A grid's row sizes as a designer writes them: whitespace-separated
// positive numbers, each a `fr` track ("1 1 2" is three rows sharing the
// height 1 : 1 : 2). Pure, so the Box setter, the designer's flow layer and
// the run view read one rule.

import type { Length } from "../../platform/renderer/types.ts";

/** The `fr` tracks of `text`; throws naming the first token that is not a positive number. */
export function parseFrTracks(text: string): Length[] {
  const tokens = text.split(/\s+/).filter((token) => token !== "");
  return tokens.map((token) => {
    const value = Number(token);
    if (!Number.isFinite(value) || value <= 0)
      throw new Error(`Row Sizes: "${token}" is not a positive number.`);
    return { unit: "fraction", value };
  });
}

/** The `fr` tracks of `text`, or none (automatic rows) when it is not a Row Sizes value. */
export function frTracksOrNone(text: string): Length[] {
  try {
    return parseFrTracks(text);
  } catch {
    return [];
  }
}

/** Whether `text` is a Row Sizes value (empty included). */
export function validFrTracks(text: string): boolean {
  try {
    parseFrTracks(text);
    return true;
  } catch {
    return false;
  }
}
