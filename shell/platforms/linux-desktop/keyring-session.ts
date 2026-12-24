// The password keyring's part of a session: it is started, what it asks is
// asked, and what the login left locked is asked about once.
import { keepOutOfDumps } from "../../../sdk/platform/native/linux/core-dumps.ts";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  asksForFirstPassword,
  enableKeyring,
  identifyAsker,
  lockedAfterLogin,
  lockedLogin,
  loginGavePassword,
  renewedKeyring,
  startKeyring,
} from "../../../sdk/platform/native/linux/keyring.ts";
import {
  serveSecretPrompter,
  type SecretAnswer,
  type SecretQuestion,
} from "../../../sdk/platform/native/linux/secret-prompter.ts";
import { openSecretService } from "../../../sdk/platform/native/linux/secret-service.ts";
import type { Turns } from "../../../sdk/platform/native/linux/turns.ts";
import { errorText } from "../../../sdk/std/errors.ts";
import { alertDialog } from "../../../sdk/system/dialog.ts";
import { notify } from "../../../sdk/system/notify.ts";
import { storage } from "../../../sdk/system/prefs/app-state.ts";
import { askSecret, firstPassword } from "./keyring-dialog.ts";
import { askAtLogin, whileLocked, type KeyringLogin } from "./keyring-login.ts";

/** How long a program's own question may have waited behind ours, and is
 *  answered with what the user has just typed. */
const JUST_NOW_MS = 10_000;

/** The user was told of old keyrings that are not copied. */
const TOLD = "yore.keyring.othersTold";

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
  /** Keeps those who look from another computer out of a question, which
   *  `cancel` takes away unanswered. */
  keepPrivate(cancel: () => void): () => void;
  checkLogin(password: string, signal: AbortSignal): ReturnType<KeyringLogin["checkLogin"]>;
  readonly signal: AbortSignal;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Says once why no program can save a password, and lets the user end it. */
function tellOfOthers(
  bus: DBusConnection,
  others: readonly string[],
  failed: (error: unknown) => void,
): void {
  if (storage.get(TOLD) !== null) return;
  storage.set(TOLD, "1");
  const whose = [
    ...(others.some((file) => file.endsWith(".keyring")) ? ["GNOME Keyring"] : []),
    ...(others.some((file) => file.endsWith(".kwl")) ? ["KWallet"] : []),
  ].join(" and ");
  notify(
    `There are passwords here from ${whose}. Yore’s password keyring copies them when it starts, so it waits for you to say so. The old files stay.`,
    { title: "Programs Cannot Save Passwords", actions: ["Copy Them"], timeout: 0 },
    () => {
      enableKeyring(bus).catch((error: unknown) => {
        failed(error);
        notify(`The password keyring did not start: ${errorText(error)}`);
      });
    },
  );
}

/** Has programs' passwords kept, and asks the user for the one that locks them. */
export async function serveKeyring(
  bus: DBusConnection,
  session: KeyringSession,
): Promise<() => void> {
  const { data, turns, signal } = session;
  const secrets = openSecretService(bus);
  /** The user said no to a question of the keyring's. */
  let refused = false;
  /** What has just unlocked the login keyring, wiped once it was used. */
  let opened: { readonly password: Uint8Array; forget(): void } | null = null;

  const ask = async (question: SecretQuestion, given: AbortSignal) => {
    const cancelled = new AbortController();
    const letGo = session.keepPrivate(() => {
      cancelled.abort();
    });
    // Never with what a listener is called with: letting go takes a promise of
    // the question's leaving, and an event is none.
    const release = () => {
      letGo();
    };
    // A dialog that is taken away never answers.
    given.addEventListener("abort", release, { once: true });
    if (given.aborted) release();
    try {
      return await askSecret(question, given, cancelled.signal);
    } finally {
      given.removeEventListener("abort", release);
      release();
    }
  };
  const unlocks = ({ asker, kind, choosing }: SecretQuestion) =>
    asker.keyring && kind === "password" && !choosing;
  const answerOf = async (
    question: SecretQuestion,
    given: AbortSignal,
  ): Promise<SecretAnswer | null> => {
    if (!unlocks(question)) return await ask(question, given);
    // It was asked while the user typed that password for our own question.
    if (opened && !question.warning) {
      const password = opened.password.slice();
      opened.forget();
      return { password, chosen: question.chosen };
    }
    const first = await asksForFirstPassword(bus, data, question.asker).catch(() => false);
    const answer = await ask(first ? firstPassword(question) : question, given);
    refused ||= answer === null && !given.aborted;
    return answer;
  };
  /** Kept for a moment, for a question that waits behind ours. */
  const keep = (password: Uint8Array) => {
    const release = keepOutOfDumps();
    const forget = () => {
      clearTimeout(timer);
      password.fill(0);
      opened = null;
      release();
    };
    const timer = setTimeout(forget, JUST_NOW_MS);
    opened = { password, forget };
  };
  /** What the login left locked, asked about in its turn. */
  const atLogin = async (gavePassword: boolean | null) => {
    const keyring = await lockedAfterLogin(bus, secrets, wait);
    if (!keyring) return;
    const done = await turns();
    const release = keepOutOfDumps();
    try {
      const password = await askAtLogin({
        locked: async () =>
          refused || signal.aborted || session.locked() ? null : await lockedLogin(secrets),
        keyring,
        renewed: () => renewedKeyring(bus, wait),
        gavePassword,
        secrets,
        ask: (question, onlyLocked) =>
          onlyLocked
            ? whileLocked(
                async () => (await lockedLogin(secrets)) !== null,
                (gone) => ask(question, AbortSignal.any([signal, gone])),
              )
            : ask(question, signal),
        checkLogin: (typed) => session.checkLogin(new TextDecoder().decode(typed), signal),
        tell(message) {
          if (!signal.aborted) void alertDialog(message, { title: "Password Keyring", signal });
        },
      });
      if (password) keep(password);
    } finally {
      release();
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
      if (typeof became === "object") {
        console.warn(
          `[linux-desktop] keyring: not started, or it would copy ${became.others.join(", ")}`,
        );
        tellOfOthers(bus, became.others, failed);
      } else if (session.atLogin && became !== "another")
        // One that was there before took what the login gave, and does not say.
        await atLogin(became === "started" ? gavePassword : null);
    })
    .catch(failed);
  return () => {
    opened?.forget();
    stop();
    secrets.dispose();
  };
}
