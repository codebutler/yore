// The password keyring's part of a session: it is started, what it asks is
// asked, and what the login left locked is asked about once.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  asksForFirstPassword,
  identifyAsker,
  knownKeeper,
  lockedAfterLogin,
  lockedLogin,
  loginGavePassword,
  startKeyring,
} from "../../../sdk/platform/native/linux/keyring.ts";
import {
  serveSecretPrompter,
  type SecretAnswer,
  type SecretQuestion,
} from "../../../sdk/platform/native/linux/secret-prompter.ts";
import { openSecretService } from "../../../sdk/platform/native/linux/secret-service.ts";
import type { Turns } from "../../../sdk/platform/native/linux/turns.ts";
import { askSecret, firstPassword } from "./keyring-dialog.ts";
import { askAtLogin, type KeyringLogin } from "./keyring-login.ts";

/** How long a program's own question may have waited behind ours, and is
 *  answered with what the user has just typed. */
const JUST_NOW_MS = 10_000;

export interface KeyringSession {
  /** Where the user's programs keep their data. */
  readonly data: string;
  /** The user's runtime folder. */
  readonly runtime: string;
  readonly turns: Turns;
  /** The desktop comes up for a login, not again after a fault. */
  readonly atLogin: boolean;
  /** The screen is locked: its password unlocks the keyring too. */
  locked(): boolean;
  checkLogin(password: string, signal: AbortSignal): ReturnType<KeyringLogin["checkLogin"]>;
  readonly signal: AbortSignal;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Has programs' passwords kept, and asks the user for the one that locks them. */
export async function serveKeyring(
  bus: DBusConnection,
  session: KeyringSession,
): Promise<() => void> {
  const { data, turns, signal } = session;
  const secrets = openSecretService(bus, { trusted: () => knownKeeper(bus) });
  /** The user said no to a question of the keyring's. */
  let refused = false;
  /** What has just unlocked the login keyring. */
  let opened: string | null = null;
  let forget: ReturnType<typeof setTimeout> | undefined;

  const unlocks = ({ asker, kind, choosing }: SecretQuestion) =>
    asker.keyring && kind === "password" && !choosing;
  const answerOf = async (
    question: SecretQuestion,
    given: AbortSignal,
  ): Promise<SecretAnswer | null> => {
    if (!unlocks(question)) return await askSecret(question, given);
    // It was asked while the user typed that password for our own question.
    const known = opened;
    opened = null;
    if (known !== null && !question.warning) return { password: known, chosen: question.chosen };
    const first = await asksForFirstPassword(bus, data, question.asker).catch(() => false);
    const answer = await askSecret(first ? firstPassword(question) : question, given);
    refused ||= answer === null && !given.aborted;
    return answer;
  };
  /** What the login left locked, asked about in its turn. */
  const atLogin = async (gavePassword: boolean) => {
    if (!(await lockedAfterLogin(bus, secrets, { wait }))) return;
    const done = await turns();
    try {
      const password = await askAtLogin({
        locked: async () =>
          refused || signal.aborted || session.locked() ? null : await lockedLogin(secrets),
        gavePassword,
        secrets,
        ask: (question) => askSecret(question, signal),
        checkLogin: (typed) => session.checkLogin(typed, signal),
      });
      opened = password;
      forget = setTimeout(() => {
        opened = null;
      }, JUST_NOW_MS);
    } finally {
      done();
    }
  };
  const failed = (error: unknown) => {
    if (!signal.aborted) console.warn("[linux-desktop] keyring:", String(error));
  };

  // Before the keyring starts, which may have to ask at once.
  const stop = await serveSecretPrompter(bus, {
    turns,
    identify: (sender) => identifyAsker(bus, sender),
    ask: answerOf,
  }).catch((error: unknown) => {
    // Another desktop's is as good to a program that wants its password.
    failed(error);
    return () => {};
  });
  const gavePassword = loginGavePassword(session.runtime);
  startKeyring(bus, data)
    .then(async (became) => {
      if (typeof became === "object")
        console.warn(
          `[linux-desktop] keyring: not started, or it would copy ${became.others.join(", ")}`,
        );
      else if (session.atLogin && became !== "another") await atLogin(gavePassword);
    })
    .catch(failed);
  return () => {
    clearTimeout(forget);
    opened = null;
    stop();
    secrets.dispose();
  };
}
