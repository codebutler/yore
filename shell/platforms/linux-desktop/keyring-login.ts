// What the desktop asks when a login leaves the login keyring locked: an
// automatic login gives no password, and one that was changed since opens it
// no more. Asked once, and not at all when the keyring holds nothing.
import type {
  SecretAnswer,
  SecretQuestion,
} from "../../../sdk/platform/native/linux/secret-prompter.ts";
import type {
  SecretCollection,
  SecretService,
} from "../../../sdk/platform/native/linux/secret-service.ts";

export interface KeyringLogin {
  /** The keyring to ask about; null when there is none, or no more. */
  locked(): Promise<SecretCollection | null>;
  /** The login gave a password, and it did not open the keyring. */
  readonly gavePassword: boolean;
  readonly secrets: Pick<SecretService, "unlockWith" | "changeWith">;
  readonly ask: (question: SecretQuestion) => Promise<SecretAnswer | null>;
  /** Whether that is the user's login password, and what the system says. */
  checkLogin(password: string): Promise<{ right: boolean; message?: string }>;
}

const question = (
  words: Pick<
    SecretQuestion,
    "title" | "message" | "description" | "continueLabel" | "cancelLabel"
  >,
): SecretQuestion => ({
  kind: "password",
  warning: "",
  choosing: false,
  choice: "",
  chosen: false,
  asker: { keyring: true, program: "", process: "" },
  ...words,
});

const UNLOCK = question({
  title: "Unlock Your Passwords",
  message: "The passwords your programs saved are locked",
  description:
    "Logging in did not unlock them. Without the password now, a program asks for it when it needs one of them.",
  continueLabel: "Unlock",
  cancelLabel: "Not Now",
});
const OLD: SecretQuestion = {
  ...UNLOCK,
  message: "Your login password does not open the password keyring",
  description:
    "If your login password was changed, the keyring still has the old one. Type the old one to unlock the passwords your programs saved.",
};
const RENEW = question({
  title: "Use Your Login Password",
  message: "The keyring is unlocked. Give it your login password?",
  description:
    "Then logging in unlocks it again, and the old password no longer does. Type the password you log in with now.",
  continueLabel: "Change",
  cancelLabel: "Keep the Old One",
});

/** Asks until an answer is right or the user says no; the right one. */
async function untilRight(
  ask: KeyringLogin["ask"],
  asked: SecretQuestion,
  problem: (password: string) => Promise<string>,
): Promise<string | null> {
  let warning = "";
  for (;;) {
    const answer = await ask({ ...asked, warning });
    if (!answer) return null;
    warning = await problem(answer.password);
    if (!warning) return answer.password;
  }
}

/** The password the keyring has now, null when it was not unlocked. */
export async function askAtLogin(login: KeyringLogin): Promise<string | null> {
  const { secrets, gavePassword, ask } = login;
  const keyring = await login.locked();
  if (!keyring) return null;
  const from = await untilRight(ask, gavePassword ? OLD : UNLOCK, async (password) =>
    (await secrets.unlockWith(keyring.path, password)) ? "" : "That is not the keyring’s password.",
  );
  if (from === null || !gavePassword) return from;
  const to = await untilRight(ask, RENEW, async (password) => {
    const { right, message } = await login.checkLogin(password);
    return right ? "" : message || "That is not your login password.";
  });
  if (to === null) return from;
  await secrets.changeWith(keyring.path, from, to);
  return to;
}
