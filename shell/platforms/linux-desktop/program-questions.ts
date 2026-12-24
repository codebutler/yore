// What other programs ask the user, counted by program and in one place: the
// portal lets each ask as often as it likes, and nobody may be asked until they
// give in. One question of a program at a time; after a no the next offers not
// to be asked again; and after some in a row the user is left alone for a while,
// and is offered it again then.
import type { NeverAgain } from "../../../sdk/system/dialog/internal/ask-to-allow.ts";

/** This many refusals in a row, and the program is refused unasked … */
const MANY = 3;
/** … until this long after the last of them. */
const WHILE_MS = 5 * 60_000;

/** A program that asks, as the portal knows it and as the user does. */
export interface AskingProgram {
  /** "" for one the portal cannot tell from others: those count as one. */
  readonly app: string;
  readonly name: string;
}

export interface ProgramQuestions {
  /** Has the user asked by `question` once the program's one before is
   *  answered. False: they said no, or the program took it away first, which
   *  counts as one: or it could ask on and on. Null: nobody was asked, by the
   *  rules here or because `question` says so. */
  ask<T>(
    program: AskingProgram,
    signal: AbortSignal,
    question: (neverAgain?: NeverAgain) => Promise<T | false | null>,
  ): Promise<T | false | null>;
}

interface Count {
  last: Promise<unknown>;
  noes: number;
  /** When the last of them was. */
  at: number;
  /** Not to be asked again before the user logs out. */
  never: boolean;
  /** Being kept for good. */
  keeping: Promise<void> | null;
}

export function createProgramQuestions(options: {
  /** What Settings keeps of it, for a program with a name of its own. */
  readonly saved: {
    /** Whether the user is not to be asked by it. */
    never(app: string): Promise<boolean>;
    refuse(program: AskingProgram): Promise<void>;
  };
  readonly now?: () => number;
}): ProgramQuestions {
  const { saved } = options;
  const now = options.now ?? (() => performance.now());
  const counts = new Map<string, Count>();
  const countOf = (app: string): Count => {
    let count = counts.get(app);
    if (!count) {
      count = { last: Promise.resolve(), noes: 0, at: 0, never: false, keeping: null };
      counts.set(app, count);
    }
    return count;
  };

  const offer = (program: AskingProgram, count: Count): NeverAgain => ({
    note: program.app
      ? `Don't Ask Again refuses whatever ${program.name} asks, until you change it in Settings, Security.`
      : "Don't Ask Again refuses whatever programs without a name of their own ask, until you log out.",
    choose() {
      if (!program.app) {
        count.never = true;
        return;
      }
      count.keeping = saved.refuse(program).catch((error: unknown) => {
        console.warn("[portal] it is not kept that the user is not to be asked:", String(error));
        count.never = true;
      });
    },
  });
  /** Whether the user is left alone now. */
  const spared = async (app: string, count: Count) => {
    await count.keeping;
    if (count.never || (app && (await saved.never(app)))) return true;
    // They still said no: the next has the way out.
    if (now() - count.at >= WHILE_MS) count.noes = Math.min(count.noes, 1);
    return count.noes >= MANY;
  };

  return {
    async ask(program, signal, question) {
      if (signal.aborted) return null;
      const count = countOf(program.app);
      const before = count.last;
      let done = () => {};
      const mine = new Promise<void>((resolve) => {
        done = resolve;
      });
      count.last = before.then(() => mine);
      const away = new Promise<false>((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            resolve(false);
          },
          { once: true },
        );
      });
      /** (One that was called off while it waited was seen by nobody.) */
      const calledOff = () => signal.aborted;
      try {
        await Promise.race([before, away]);
        if (calledOff() || (await spared(program.app, count)) || calledOff()) return null;
        const answer = await Promise.race([
          question(count.noes ? offer(program, count) : undefined),
          away,
        ]);
        if (answer === null) return null;
        count.noes = answer === false ? count.noes + 1 : 0;
        count.at = now();
        return answer;
      } finally {
        done();
      }
    },
  };
}
