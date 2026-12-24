// What the user is being asked right now, and on which window: a dialog or a
// file panel, wherever it is drawn. The program that asked goes on with the
// answer, so the document it asked about must still be the one there.
import { onAbort } from "../../std/internal/abort.ts";
import type { Window } from "./widgets/window.ts";

interface Question {
  /** The window it is on; null: it is before every window. */
  readonly on: Window | null;
  readonly isOver?: (() => boolean) | undefined;
}

const questions = new Set<Question>();

/** Notes a question on `on` until `answer` settles. One that `signal` or
 *  `isOver` ends has no answer. */
export function noteQuestion(
  on: Window | null | undefined,
  answer: Promise<unknown>,
  { signal, isOver }: { signal?: AbortSignal | null | undefined; isOver?: () => boolean } = {},
): void {
  if (signal?.aborted) return;
  const question: Question = { on: on ?? null, isOver };
  questions.add(question);
  // Whoever asked goes on first, perhaps with another question.
  const end = () => {
    setTimeout(() => questions.delete(question), 0);
  };
  void answer.then(end, end);
  if (signal) onAbort(signal, end);
}

/** Whether the user is asked something on `win` or before every window. */
export function isAsked(win: Window): boolean {
  for (const question of questions) {
    if (question.isOver?.()) questions.delete(question);
    else if (question.on === null || question.on === win) return true;
  }
  return false;
}
