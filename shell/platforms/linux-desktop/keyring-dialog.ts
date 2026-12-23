// The keyring's questions (secret-prompter.ts) as Yore's dialogs: a password
// to unlock it, a new one, and a yes or no. What they say is the caller's;
// who the caller is, is not, and stands below.
import {
  Box,
  Checkbox,
  dangerColor,
  foregroundColor,
  Input,
  Text,
} from "../../../sdk/gui/toolkit.ts";
import type {
  SecretAnswer,
  SecretAsker,
  SecretQuestion,
} from "../../../sdk/platform/native/linux/secret-prompter.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";

/** What is known of who asks. The program that made the keyring ask is not:
 *  the bus does not say, and it could say anything itself. */
export function askedBy({ keyring, program }: SecretAsker): string {
  if (keyring)
    return program ? `The password keyring asks (${program})` : "The password keyring asks";
  return program
    ? `The program “${program}” asks, not the password keyring`
    : "A program that is not known asks, not the password keyring";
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

export async function askSecret(
  question: SecretQuestion,
  signal: AbortSignal,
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
    const say = (text: string, style: "bold" | "body" = "body") => {
      const said = new Text(text).style(style);
      if (text) body.child(said);
      return said;
    };
    say(question.message, "bold");
    say(question.description);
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
    say(problem || question.warning).foreground(dangerColor());
    body.child(new Text(askedBy(question.asker)).size(12).foreground(foregroundColor(0.5)));
    const dialog = customDialog({
      title: question.title || "Password Keyring",
      body,
      okLabel: question.continueLabel || "OK",
      cancelLabel: question.cancelLabel || "Cancel",
      ...(fields[0] ? { initialFocus: fields[0].input } : {}),
      signal,
    });
    const yes = await dialog.result();
    const [first = "", second = first] = fields.map(({ input }) => input.getValue());
    if (!yes) return null;
    problem = question.choosing ? newPasswordProblem(first, second, warned) : "";
    if (!problem) return { password: first, chosen };
    warned = first === second;
  }
}
