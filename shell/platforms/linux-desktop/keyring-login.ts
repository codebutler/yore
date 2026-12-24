// What the desktop asks when a login leaves the login keyring locked: an
// automatic login gives no password, and one that was changed since opens it
// no more. Asked once, and not at all when the keyring holds nothing.
import { changeKeyringPassword, reasonOf } from "../../../sdk/platform/native/linux/keyring.ts";
import type { SecretCollection } from "../../../sdk/platform/secrets.ts";
import type {
  SecretAnswer,
  SecretQuestion,
} from "../../../sdk/platform/native/linux/secret-prompter.ts";
import type {
  PasswordTaker,
  SecretService,
} from "../../../sdk/platform/native/linux/secret-service.ts";

export interface KeyringLogin {
  /** The keyring to ask about; null when there is none, or no more. */
  locked(): Promise<SecretCollection | null>;
  /** Who keeps it, and is told a password. */
  readonly keyring: PasswordTaker;
  /** The keyring as it is on the disk, after a change that failed: that is
   *  what the next login finds. Null when it did not come back. */
  readonly renewed: () => Promise<PasswordTaker | null>;
  /** Whether the login gave a password, which did not open the keyring; null
   *  when that is not known. */
  readonly gavePassword: boolean | null;
  readonly secrets: Pick<SecretService, "unlockWith" | "changeWith" | "lock">;
  /** `whileLocked`: the question goes, unanswered, once the keyring is open. */
  readonly ask: (question: SecretQuestion, whileLocked: boolean) => Promise<SecretAnswer | null>;
  /** Whether that is the user's login password, and what the system says. */
  checkLogin(password: Uint8Array): Promise<{ right: boolean; message?: string }>;
  /** Tells the user what did not work. */
  readonly tell: (message: string) => void;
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
const EITHER: SecretQuestion = {
  ...UNLOCK,
  description:
    "Logging in did not unlock them. If your login password was changed, the keyring still has the old one: type that.",
};
const RENEW = question({
  title: "Use Your Login Password",
  message: "The keyring is unlocked. Give it your login password?",
  description:
    "Then logging in unlocks it again, and the old password no longer does. Type the password you log in with now.",
  continueLabel: "Change",
  cancelLabel: "Keep the Old One",
});

/** Shows a question about a locked keyring until it is answered, or the keyring
 *  was opened by another way: the screen's password opens it too. `show` has to
 *  answer once it is gone. */
export async function whileLocked<T>(
  isLocked: () => Promise<boolean>,
  show: (gone: AbortSignal) => Promise<T>,
  lookMs = 2000,
): Promise<T> {
  const gone = new AbortController();
  // Looked for: not every keeper tells that the system's login opened it.
  const looks = setInterval(() => {
    isLocked().then(
      (locked) => {
        if (!locked) gone.abort();
      },
      // One that does not answer is not open.
      () => {},
    );
  }, lookMs);
  try {
    return await show(gone.signal);
  } finally {
    clearInterval(looks);
  }
}

/** Asks until an answer is right or the user says no; the right one. */
async function untilRight(
  ask: KeyringLogin["ask"],
  asked: SecretQuestion,
  problem: (password: Uint8Array) => Promise<string>,
): Promise<Uint8Array | null> {
  let warning = "";
  for (;;) {
    const answer = await ask({ ...asked, warning }, asked !== RENEW);
    if (!answer) return null;
    warning = await problem(answer.password);
    if (!warning) return answer.password;
    answer.password.fill(0);
  }
}

/** The password the keyring has now, for whoever wipes it; null when it was
 *  not unlocked. */
export async function askAtLogin(login: KeyringLogin): Promise<Uint8Array | null> {
  const { secrets, keyring, gavePassword, ask, tell } = login;
  const found = await login.locked();
  if (!found) return null;
  const { path } = found;
  const first = gavePassword === null ? EITHER : gavePassword ? OLD : UNLOCK;
  let from: Uint8Array | null;
  try {
    from = await untilRight(ask, first, async (password) =>
      (await secrets.unlockWith(keyring, path, password))
        ? ""
        : "That is not the keyring’s password.",
    );
  } catch (error) {
    tell(`The password keyring could not be unlocked. ${reasonOf(error)}`);
    return null;
  }
  if (!from || gavePassword === false) return from;
  if (gavePassword === null) {
    // Whether it is worth offering: not when it is the login's already.
    const same = await login.checkLogin(from).then(
      ({ right }) => right,
      () => true,
    );
    if (same) return from;
  }
  const to = await untilRight(ask, RENEW, async (password) => {
    const { right, message } = await login
      .checkLogin(password)
      .catch((error: unknown) => ({ right: false, message: reasonOf(error) }));
    return right ? "" : message || "That is not your login password.";
  });
  if (!to) return from;
  const { opens, problem } = await changeKeyringPassword(
    secrets,
    keyring,
    login.renewed,
    path,
    from,
    to,
  );
  if (problem) tell(problem);
  for (const each of [from, to]) if (each !== opens) each.fill(0);
  return opens;
}
