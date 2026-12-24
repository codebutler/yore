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
        text: "The folder is gone. Sync goes on when it is back.",
        choices: [LOOK_AGAIN],
      };
    case "unreadable":
      return {
        text: "The folder can’t be opened. Sync goes on when it can.",
        choices: [LOOK_AGAIN],
      };
    case "other":
      if (!stop.files && !stop.folders)
        return {
          text: "This is not the folder that was synced. Sync checks it again in a moment.",
          choices: [LOOK_AGAIN],
        };
      return {
        text: `${stop.files ? `${of} are` : folders(stop.folders ?? 0)} missing here. This may be another folder. Nothing was deleted on other computers.`,
        choices: [LOOK_AGAIN, back],
      };
    case "empty":
      return {
        text: `None of the ${String(stop.known)} synced files are here. Nothing was deleted on other computers.`,
        choices: missing,
      };
    case "many":
      return {
        text: `${of} are gone. Nothing was deleted on other computers.`,
        choices: missing,
      };
  }
}

/** What is said of files that only the user's own `.syncignore` keeps back. */
export function letOutWords(rules: readonly string[]): string {
  const named = rules.map((rule) => `“${rule}”`).join(", ");
  return `Sync files you kept back? Another computer’s .syncignore no longer leaves out ${named}. They are still only here.`;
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
  unreadable: "can’t be read",
  link: "is a link and is not synced",
  large: `is larger than ${String(MAX_FILE_BYTES / (1024 * 1024))} MB and is not synced`,
  trash: "was deleted elsewhere, but couldn’t go to the Trash here",
  write: "couldn’t be written",
  full: "waits: the disk is almost full",
  spelling: "waits: another file here has the same name in other letters",
};

export function problemWords(problem: ShareProblem): string {
  return `${problem.path || "The folder"} ${PROBLEM_WORDS[problem.why]}.`;
}
