// Talking to a helper that checks a password with PAM, a line at a time, as
// polkit's own helper speaks: `PAM_PROMPT_ECHO_OFF Password: ` is answered by
// a line, and `SUCCESS` or `FAILURE` ends it. Ours for the lock screen is
// `yore-pam-helper` (scripts/native/linux/yore-pam-helper.c).
import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";

/** Whether `value` is one line to a helper, and no more. */
export const isOneLine = (value: string): boolean =>
  !["\r", "\n", "\0"].some((end) => value.includes(end));

/** What was typed, a line each, as bytes for a helper: gone from memory once
 *  `use` is done with them. */
export async function withLines<T>(
  lines: readonly string[],
  use: (bytes: Uint8Array) => Promise<T>,
): Promise<T> {
  const bytes = new TextEncoder().encode(lines.map((line) => `${line}\n`).join(""));
  try {
    return await use(bytes);
  } finally {
    bytes.fill(0);
  }
}

export interface PamAnswers {
  readonly signal: AbortSignal;
  /** The answer to a question; null gives up. */
  readonly answer: (question: string, secret: boolean) => Promise<string | null>;
  /** Something it says and wants no answer to. */
  readonly say?: (message: string) => void;
}

/** How long a helper that was convinced may go on handing the password to
 *  whom it unlocks. */
const HANDING_ON_MS = 15_000;

/** Answers a helper until it is done: true when it was convinced. One that
 *  ends without saying so was not. */
export function converse(
  helper: {
    readonly input: Writable;
    readonly output: Readable;
    readonly end: (convinced: boolean) => void;
  },
  options: PamAnswers,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let unread = "";
    let done = false;
    const end = (finish: () => void, convinced = false) => {
      if (done) return;
      done = true;
      options.signal.removeEventListener("abort", stop);
      helper.end(convinced);
      finish();
    };
    const stop = () => {
      end(() => {
        reject(new Error("It was called off"));
      });
    };
    const fail = (error: unknown) => {
      end(() => {
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    };
    const heard = (line: string) => {
      const at = line.indexOf(" ");
      const kind = at < 0 ? line : line.slice(0, at);
      const said = at < 0 ? "" : line.slice(at + 1);
      if (kind === "PAM_PROMPT_ECHO_OFF" || kind === "PAM_PROMPT_ECHO_ON")
        options.answer(said.trim(), kind === "PAM_PROMPT_ECHO_OFF").then((answer) => {
          // A line of its own ends the answer, so one may not hold another.
          if (answer === null || !isOneLine(answer)) stop();
          else if (!done)
            void withLines(
              [answer],
              (bytes) =>
                new Promise<void>((written) => {
                  helper.input.write(bytes, () => {
                    written();
                  });
                }),
            );
        }, fail);
      else if (kind === "PAM_ERROR_MSG" || kind === "PAM_TEXT_INFO") options.say?.(said);
      else if (kind === "SUCCESS" || kind === "FAILURE")
        end(() => {
          resolve(kind === "SUCCESS");
        }, kind === "SUCCESS");
    };
    options.signal.addEventListener("abort", stop, { once: true });
    if (options.signal.aborted) stop();
    helper.output.setEncoding("utf8");
    helper.output.on("data", (data: string) => {
      const lines = (unread + data).split("\n");
      unread = lines.pop() ?? "";
      for (const line of lines) heard(line);
    });
    for (const stream of new Set([helper.input, helper.output])) stream.on("error", fail);
    helper.output.on("close", () => {
      end(() => {
        resolve(false);
      });
    });
  });
}

/** `yore-pam-helper` for a question that is no login: a wrong answer does not
 *  count as a failed one, of which three lock an account (pam_faillock). */
export const uncounted = (helper: string): readonly [string, string] => [helper, "check"];

/** That an account is locked, where PAM `said` so, for the user; "" where it did
 *  not. pam_faillock says it in two lines: "The account is locked due to 3
 *  failed logins." and "(10 minutes left to unlock)". */
export function lockedMessage(said: readonly string[]): string {
  const minutes = said
    .map((line) => /\((\d+) minutes? left to unlock\)/.exec(line)?.[1])
    .find(Boolean);
  if (minutes)
    return `Too many wrong passwords. Try again in ${minutes === "1" ? "a minute" : `${minutes} minutes`}.`;
  return said.some((line) => /account is locked due to \d+ failed login/.test(line))
    ? "Too many wrong passwords. This account is locked."
    : "";
}

/** What PAM `said`, for the user. */
export const pamMessage = (said: readonly string[]): string =>
  lockedMessage(said) || (said.at(-1) ?? "");

/** Whether `password` is that of the user this runs as. The first secret asked
 *  for is it, unless it is empty; the rest goes to `help`. `message` is what
 *  the system says about it (an account locked after too many tries). */
export async function checkPassword(
  helper: string | readonly [path: string, argument: string],
  password: string,
  help: Pick<PamAnswers, "signal"> & {
    readonly ask?: PamAnswers["answer"];
    readonly say?: PamAnswers["say"];
  },
): Promise<{ right: boolean; message?: string }> {
  const [path, ...args] = typeof helper === "string" ? [helper] : helper;
  const child = spawn(path, args, { stdio: ["pipe", "pipe", "ignore"] });
  const missing = new Promise<never>((_, reject) => {
    child.on("error", reject);
  });
  const heard: string[] = [];
  let given = password;
  const right = await Promise.race([
    missing,
    converse(
      {
        input: child.stdin,
        output: child.stdout,
        end(convinced) {
          const kill = () => child.kill("SIGKILL");
          if (!convinced) {
            kill();
            return;
          }
          // Nobody waits for the rest: whoever it is about is in.
          const late = setTimeout(kill, HANDING_ON_MS);
          late.unref();
          child.once("exit", () => {
            clearTimeout(late);
          });
        },
      },
      {
        signal: help.signal,
        answer(question, secret) {
          if (!secret || !given) return help.ask?.(question, secret) ?? Promise.resolve(null);
          const first = given;
          given = "";
          return Promise.resolve(first);
        },
        say: (said) => {
          heard.push(said);
          help.say?.(pamMessage(heard));
        },
      },
    ),
  ]);
  const message = pamMessage(heard);
  return message && !right ? { right, message } : { right };
}
