// What Yore says of a share that stopped, and of files that are not in step:
// one wording for the tray, the Sync Status window and whoever shows it next.

import type { ProblemReason } from "./disk.ts";
import { MAX_FILE_BYTES, type ShareRole } from "./protocol.ts";
import type { ShareProblem, ShareStop, StopAnswer } from "./status.ts";

export interface StopChoice {
  readonly answer: StopAnswer;
  readonly label: string;
}

export interface StopWords {
  /** What happened, and what did not happen because of it. */
  readonly text: string;
  /** What the user can say to it, the harmless one first. */
  readonly choices: readonly StopChoice[];
}

const LOOK_AGAIN: StopChoice = { answer: "again", label: "Look Again" };

function folders(count: number): string {
  return count === 1 ? "A folder is" : `${String(count)} folders are`;
}

function files(count: number): string {
  return count === 1 ? "1 file" : `${String(count)} files`;
}

export function stopWords(stop: ShareStop, role?: ShareRole): StopWords {
  const of = `${String(stop.files)} of ${files(stop.known)}`;
  if (stop.from !== undefined) {
    const more = stop.trashed
      ? ` ${String(stop.trashed)} more ${stop.trashed === 1 ? "is" : "are"} in the Trash already.`
      : "";
    return {
      text: `${stop.from} deleted ${of}. They are still here.${more}`,
      choices: [
        { answer: "keep", label: "Keep Them" },
        { answer: "delete", label: "Delete Here Too" },
      ],
    };
  }
  const back: StopChoice = { answer: "keep", label: "Get Them Back" };
  // Who only reads the folder deletes nothing for the others.
  const missing =
    role === "read-only"
      ? [back]
      : [back, { answer: "delete", label: "Delete Everywhere" } as const];
  switch (stop.why) {
    case "gone":
      return {
        text: "The folder is not there. Sync goes on when it is back.",
        choices: [LOOK_AGAIN],
      };
    case "unreadable":
      return {
        text: "The folder cannot be opened. Sync goes on when it can.",
        choices: [LOOK_AGAIN],
      };
    case "other":
      if (!stop.files && !stop.folders)
        return {
          text: "Another folder is in the place of the one that was synced. Sync looks at it again in a moment.",
          choices: [LOOK_AGAIN],
        };
      return {
        text: `${stop.files ? `${of} are` : folders(stop.folders ?? 0)} not here, and this may be another folder than the one that was synced. The other computers were not told.`,
        choices: [LOOK_AGAIN, back],
      };
    case "empty":
      return {
        text: `Nothing that was synced is in the folder any more (${files(stop.known)}). The other computers were not told.`,
        choices: missing,
      };
    case "many":
      return {
        text: `${of} are gone. The other computers were not told.`,
        choices: missing,
      };
  }
}

/** What is said of files that only the user's own `.syncignore` keeps back. */
export function letOutWords(rules: readonly string[]): string {
  const named = rules.map((rule) => `“${rule}”`).join(", ");
  return `The .syncignore of another computer took the place of yours, and would let more out: ${named}. What yours kept back is still only here.`;
}
export const LET_OUT_LABEL = "Sync It Too";

/** The id of that question: the rules the user was shown. */
const LIST = "list ";
export const listQuestion = (rules: readonly string[]): string => LIST + JSON.stringify(rules);
/** The rules a question is about; null for one about a stop. */
export function questionRules(question: string): string[] | null {
  if (!question.startsWith(LIST)) return null;
  const rules: unknown = JSON.parse(question.slice(LIST.length));
  return Array.isArray(rules) ? rules.map(String) : [];
}

const PROBLEM_WORDS: Record<ProblemReason, string> = {
  unreadable: "cannot be read",
  link: "is a link, and what it leads to is not synced",
  large: `is larger than ${String(MAX_FILE_BYTES / (1024 * 1024))} MB and is not synced`,
  trash: "was deleted elsewhere, but could not go to the Trash",
  write: "could not be written",
  full: "waits, for the disk is almost full. It comes once there is room",
  spelling:
    "came from elsewhere, and a file here that is not synced has that name in other letters",
};

export function problemWords(problem: ShareProblem): string {
  return `${problem.path || "The folder"} ${PROBLEM_WORDS[problem.why]}.`;
}
