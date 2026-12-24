// The keyring's questions (secret-prompter.ts) as Yore's dialogs: a password
// to unlock it, a new one, and a yes or no. What they say is the caller's;
// who the caller is, is not, and stands above.
import { Box, Checkbox, dangerColor, Input, Text } from "../../../sdk/gui/toolkit.ts";
import type {
  SecretAnswer,
  SecretAsker,
  SecretQuestion,
} from "../../../sdk/platform/native/linux/secret-prompter.ts";
import { keepOutOfDumps } from "../../../sdk/platform/native/linux/core-dumps.ts";
import { plainText } from "../../../sdk/platform/native/linux/plain-text.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";

/** Of the caller's words, in pixels; more of them scrolls. */
const WORDS_HEIGHT = 150;

/** What the kernel says of a program whose file is not there any more. */
const GONE = / \(deleted\)$/;

/** A program's path, cut in the middle: its folder and its name both show. */
function shortPath(path: string): string {
  const all = Array.from(plainText(path, 4096));
  return all.length > 120
    ? `${all.slice(0, 60).join("")}…${all.slice(-60).join("")}`
    : all.join("");
}

/** What is known of who asks. The program that made the keyring ask is not:
 *  the bus does not say, and it could say anything itself. */
export function askedBy({ keyring, program }: SecretAsker): string {
  if (keyring) return "The password keyring asks.";
  const who = shortPath(program.replace(GONE, "")) || "A program that is not known";
  return `${who} asks. It is not known to be the password keyring${
    GONE.test(program) ? ": its file was updated or removed. Log in again to be sure." : "."
  }`;
}

/** What is wrong with a new password, or worth saying once; "" goes on. */
export function newPasswordProblem(first: string, second: string, warned: boolean): string {
  if (first !== second) return "The two are not the same.";
  if (!first && !warned)
    return "Without a password, anyone who can read this computer’s files can read what is kept. Go on again to have none.";
  return "";
}

/** The first question about a login keyring that has no password yet: the
 *  keyring only says to unlock it, and would keep whatever is typed. */
export const firstPassword = (question: SecretQuestion): SecretQuestion => ({
  ...question,
  title: "New Keyring Password",
  message: "Choose the password that locks your passwords",
  description:
    "The passwords programs save are kept locked on this computer. With your login password they are unlocked when you log in.",
  choosing: true,
  continueLabel: "Create",
});

async function askSecret(
  question: SecretQuestion,
  signal: AbortSignal,
  /** Takes it away as Cancel does. */
  cancelled: AbortSignal,
): Promise<SecretAnswer | null> {
  let problem = "";
  let warned = false;
  let { chosen } = question;
  for (;;) {
    const fields =
      question.kind === "confirm"
        ? []
        : (question.choosing ? ["Password", "The same again"] : ["Password"]).map((name) => ({
            name,
            input: new Input().type("password").ariaLabel(name).wFull(),
          }));
    const body = new Box().flexCol().gap(8).w(340);
    // The desktop's own words come first. The caller's, however long, are in a
    // box of their own: they push neither these nor the buttons away.
    body.child(new Text(askedBy(question.asker)));
    const words = new Box().flexCol().gap(8).maxH(WORDS_HEIGHT).scrollY();
    for (const [text, style] of [
      [question.message, "bold"],
      [question.description, "body"],
    ] as const)
      if (text) words.child(new Text(text).style(style));
    if (question.warning) words.child(new Text(question.warning).foreground(dangerColor()));
    body.child(words);
    for (const { name, input } of fields) {
      if (fields.length > 1) body.child(new Text(name).style("caption"));
      body.child(input);
    }
    if (fields.length)
      body.child(
        new Checkbox(fields.length > 1 ? "Show the passwords" : "Show the password").onChange(
          (on) => {
            for (const { input } of fields) input.type(on ? "text" : "password");
          },
        ),
      );
    if (question.choice)
      body.child(
        new Checkbox(question.choice).checked(chosen).onChange((on) => {
          chosen = on;
        }),
      );
    if (problem) body.child(new Text(problem).foreground(dangerColor()));
    const dialog = customDialog({
      // Another program's own title could be the keyring's.
      title: question.asker.keyring
        ? question.title || "Password Keyring"
        : `A Program ${question.kind === "confirm" ? "Has a Question" : "Asks for a Password"}`,
      body,
      okLabel: question.continueLabel || "OK",
      cancelLabel: question.cancelLabel || "Cancel",
      ...(fields[0] ? { initialFocus: fields[0].input } : {}),
      signal,
    });
    const dismiss = () => {
      dialog.dismiss();
    };
    cancelled.addEventListener("abort", dismiss, { once: true });
    if (cancelled.aborted) dismiss();
    const yes = await dialog.result().finally(fields.length ? keepOutOfDumps(signal) : null);
    cancelled.removeEventListener("abort", dismiss);
    const [first = "", second = first] = fields.map(({ input }) => input.getValue());
    if (!yes) return null;
    problem = question.choosing ? newPasswordProblem(first, second, warned) : "";
    if (!problem) return { password: new TextEncoder().encode(first), chosen };
    warned = first === second;
  }
}

/** Asks while nobody looks on from another computer. */
export async function askPrivately(
  question: SecretQuestion,
  session: {
    /** The desktop's life. At its end the question goes and never answers. */
    readonly signal: AbortSignal;
    /** Nobody needs the answer any more: the question goes as Cancel takes it
     *  away, and answers null. Whoever waits for it goes on. */
    readonly gone?: AbortSignal;
    /** Keeps those who look on out of it; `cancel` takes it away. */
    keepPrivate(cancel: () => void): () => void;
  },
): Promise<SecretAnswer | null> {
  const { signal, gone } = session;
  const cancelled = new AbortController();
  const cancel = () => {
    cancelled.abort();
  };
  const letGo = session.keepPrivate(cancel);
  // Never with what a listener is called with: letting go takes a promise of
  // the question's leaving, and an event is none.
  const release = () => {
    letGo();
  };
  signal.addEventListener("abort", release, { once: true });
  if (signal.aborted) release();
  gone?.addEventListener("abort", cancel, { once: true });
  if (gone?.aborted) cancel();
  try {
    return await askSecret(question, signal, cancelled.signal);
  } finally {
    signal.removeEventListener("abort", release);
    gone?.removeEventListener("abort", cancel);
    release();
  }
}
