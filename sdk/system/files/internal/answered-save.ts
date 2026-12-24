// A document window's save of a file that another program has changed. The save
// is refused (`ECHANGED`), and what it was to write is kept at once, before the
// user is asked whose version stays: a window that goes away unanswered loses
// nothing. The save is then made again with the answer. Either way the other
// version is kept first: in the file's history or, where none is kept of it, in
// a file beside it. Where neither is possible nothing is replaced. The answer
// goes for what the file holds then, so it needs no `base`.
//
// For the desktop's document service: a program's own write has no say in it.

import type { WriteOptions } from "../../files.ts";
import type { WriteCtx } from "./file-records.ts";

/** Whose version stays in the file: the window's own, or what is there. */
export type SaveAnswer = "mine" | "theirs";
/** "open": the user is still being asked, and the window's text has changed. */
export type AskedSave = SaveAnswer | "open";

/** (No symbol: an app in a worker sends its options to the desktop.) */
interface AnsweredOptions extends WriteOptions {
  readonly answer: AskedSave;
}

export function answered<T extends WriteOptions>(
  options: T,
  answer: AskedSave,
): Omit<T, "base"> & Pick<AnsweredOptions, "answer"> {
  const { base: _, ...rest } = options;
  return { ...rest, answer };
}

export function answerOf(options: WriteOptions | undefined): AskedSave | undefined {
  const answer = (options as Partial<AnsweredOptions> | undefined)?.answer;
  return answer === "mine" || answer === "theirs" || answer === "open" ? answer : undefined;
}

/** What a write's context says of it. Only a window can ask whose version stays:
 *  a write that no window makes is refused, and what it was to write is its
 *  program's to keep. */
export function changeContext(options: WriteOptions): Pick<WriteCtx, "base" | "answer"> {
  const answer = answerOf(options);
  const modifiedAt = options.base?.modifiedAt;
  return {
    ...(answer ? { answer } : {}),
    ...(modifiedAt === undefined
      ? {}
      : { base: { modifiedAt, ...(options.window ? {} : { isProgram: true }) } }),
  };
}

/** Whether what the write leaves in the file `id` is the user's own doing here,
 *  which no window asks about: a window's save, or an older version put back. */
export function isOwnWrite(context: WriteCtx | undefined, id: string): boolean {
  return context?.reason === "restore" || context?.sessionFor?.(id) !== undefined;
}

/** Whose text a save sets aside while the user is asked: a window's session with
 *  a file has one such version at a time, and a later one takes its place. Null:
 *  nothing says whose it is, so it is never taken away again. */
export function asideKey(id: string, context: WriteCtx | undefined): string | null {
  const session = context?.session ?? context?.sessionFor?.(id);
  return session ? `${id} ${session}` : null;
}

/** The name of a file that keeps one of two versions of `name`. */
export function besideName(name: string, kept: SaveAnswer): string {
  const dot = name.lastIndexOf(".");
  const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  return `${stem} (${kept === "mine" ? "your version" : "other version"})${ending}`;
}
