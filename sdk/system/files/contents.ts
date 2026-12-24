// Finding files by what is in them. Not a Wren service: a program that asks
// would read the user's files without being asked for it.
import {
  textIndexHost,
  type TextHit,
  type TextIndexHost,
  type TextIndexState,
} from "../../platform/text-index.ts";

export type { TextHit, TextIndexState };

/** What finds files by their contents here; null where only names are known. */
export const fileContents = (): TextIndexHost | null => textIndexHost();
