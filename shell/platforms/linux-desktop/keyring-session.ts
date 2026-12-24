// The password keyring's part of a session: it is started, what it asks is
// asked, and what the login left locked is asked about once.
import { keepOutOfDumps } from "../../../sdk/platform/native/linux/core-dumps.ts";
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  asksForFirstPassword,
  enableKeyring,
  hasKeyring,
  identifyAsker,
  knownKeyring,
  lockedAfterLogin,
  lockedLogin,
  loginGavePassword,
  othersKeyrings,
  renewedKeyring,
  startKeyring,
} from "../../../sdk/platform/native/linux/keyring.ts";
import {
  guardKeyrings,
  isFileOf,
  keyringFolder,
  type Tended,
} from "../../../sdk/platform/native/linux/keyring-files.ts";
import {
  serveSecretPrompter,
  type SecretAnswer,
  type SecretQuestion,
} from "../../../sdk/platform/native/linux/secret-prompter.ts";
import {
  openSecretService,
  type SecretService,
} from "../../../sdk/platform/native/linux/secret-service.ts";
import type { Turns } from "../../../sdk/platform/native/linux/turns.ts";
import { errorText } from "../../../sdk/std/errors.ts";
import { alertDialog } from "../../../sdk/system/dialog.ts";
import { notify, type Notification } from "../../../sdk/system/notify.ts";
import { storage } from "../../../sdk/system/prefs/app-state.ts";
import { dateTimeText } from "../../../sdk/system/time-format.ts";
import { askPrivately, firstPassword } from "./keyring-dialog.ts";
import { keepKeyrings, mendKeyrings, type Unsaved } from "./keyring-keeper.ts";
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

/** How long the old passwords are waited for, in seconds. */
const COPY_LOOKS = 600;

const TITLE = { title: "Saved Passwords", timeout: 0 } as const;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Says once why no program can save a password, and lets the user end it. */
function tellOfOthers(
  bus: DBusConnection,
  { data, signal }: KeyringSession,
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
    `Copy your saved passwords from ${whose} to Yore? Until then, programs can’t save passwords.`,
    { title: "Saved Passwords", actions: ["Copy Passwords"], timeout: 0 },
    () => {
      enableKeyring(bus)
        .then(async () => {
          // Some are copied only once the keyring is unlocked.
          for (let looks = 0; looks < COPY_LOOKS && !signal.aborted; looks++) {
            if (!othersKeyrings(data).length) {
              notify("Your passwords are copied.", { title: TITLE.title });
              return;
            }
            await wait(1000);
          }
        })
        .catch((error: unknown) => {
          failed(error);
          notify(`Couldn’t copy your passwords. ${errorText(error)}`);
        });
    },
  );
}

/** Says what became of the user's passwords before the keyring started. */
function tellOfMended({ mended, lost, emptied }: Tended, startOver: () => void): void {
  const [first] = mended;
  if (first)
    notify(`Yore put back your saved passwords from ${dateTimeText(first.savedAt)}.`, TITLE);
  if (emptied.length)
    notify("Your saved passwords are gone. Enter them again when programs ask.", TITLE);
  if (lost.length)
    notify(
      "Your saved passwords can’t be read. Start over? The damaged file is kept.",
      { ...TITLE, actions: ["Start Over"] },
      startOver,
    );
}

const UNSAVED: Record<Exclude<Unsaved, "saved" | "over">, string> = {
  full: "The disk is full, so new passwords aren’t saved. Make space.",
  locked: "New passwords aren’t saved. Unlock your passwords in Settings ▸ Secrets.",
  failing: "New passwords can’t be saved. Check your disk.",
  gone: "Your newest passwords are gone. Enter them again when programs ask.",
};

/** Says that passwords are not saved, and once they are. */
function unsavedTeller(): (unsaved: Unsaved) => void {
  let shown: Notification | null = null;
  return (unsaved) => {
    shown?.dismiss();
    shown = null;
    if (unsaved === "over") return;
    if (unsaved === "saved") notify("Your new passwords are saved now.", { title: TITLE.title });
    else shown = notify(UNSAVED[unsaved], TITLE);
  };
}

/** Has a keyring write all it has. It does so for any change: one password's
 *  name is set to what it is. */
export async function saveKeyringAgain(
  secrets: Pick<SecretService, "collections" | "items" | "rename">,
  file: string,
): Promise<"asked" | "locked" | "nothing"> {
  const keyring = (await secrets.collections()).find(({ path }) => isFileOf(file, path));
  if (!keyring?.size) return "nothing";
  if (keyring.locked) return "locked";
  const items = await secrets.items(keyring.path);
  // It is said to be saved now, so it had better be the last one that was.
  const [last] = items.sort((a, b) => b.modified - a.modified);
  if (!last) return "nothing";
  await secrets.rename(last.path, last.label);
  return "asked";
}

/** Has programs' passwords kept, and asks the user for the one that locks them. */
export async function serveKeyring(
  bus: DBusConnection,
  session: KeyringSession,
): Promise<() => void> {
  const { data, turns, signal } = session;
  const folder = keyringFolder(data);
  const files = guardKeyrings(folder);
  const secrets = openSecretService(bus, undefined, files.saving);
  /** The user said no to a question of the keyring's. */
  let refused = false;
  /** What has just unlocked the login keyring, wiped once it was used. */
  let opened: { readonly password: Uint8Array; forget(): void } | null = null;

  const ask = (question: SecretQuestion, gone?: AbortSignal) =>
    askPrivately(question, {
      signal,
      ...(gone ? { gone } : {}),
      keepPrivate: (cancel) => session.keepPrivate(cancel),
    });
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
        files,
        ask: (question, onlyLocked) =>
          onlyLocked
            ? whileLocked(
                async () => (await lockedLogin(secrets)) !== null,
                (gone) => ask(question, gone),
              )
            : ask(question),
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
  const copies = new Map<string, bigint>();
  /** Says that passwords were put back which the keyring has not read: only
   *  once it can end without losing others. */
  let tellOfWaiting: (() => void) | null = null;
  const mendFirst = () =>
    mendKeyrings({
      folder,
      copies,
      atLogin: session.atLogin,
      known: async () => {
        if (!(await hasKeyring(bus))) return null;
        const paths = (await secrets.collections()).map(({ path }) => path);
        return { paths, startedAt: (await knownKeyring(bus))?.startedAt ?? 0 };
      },
      restart: () => renewedKeyring(bus, wait),
      tell(found, startOver, isLoaded) {
        const [waiting] = isLoaded ? [] : found.mended;
        if (waiting)
          tellOfWaiting = () => {
            const from = dateTimeText(waiting.savedAt);
            notify(`Restart the computer to get back your saved passwords from ${from}.`, TITLE);
          };
        tellOfMended(isLoaded ? found : { ...found, mended: [] }, () => {
          startOver()
            .then(() => startKeyring(bus, data))
            .catch((error: unknown) => {
              failed(error);
              notify(`Couldn’t start over. ${errorText(error)}`);
            });
        });
      },
    });
  const keepFiles = () => {
    if (signal.aborted) return;
    // Its writes are looked at by the keeper, and not by `files` too.
    const plain = openSecretService(bus);
    signal.addEventListener("abort", () => {
      plain.dispose();
    });
    keepKeyrings({
      folder,
      copies,
      owner: async () => {
        const keyring = await knownKeyring(bus);
        return keyring?.isOo7
          ? { name: keyring.name, startedAt: keyring.startedAt ?? Infinity }
          : null;
      },
      saveAgain: (file) => saveKeyringAgain(plain, file),
      tell: unsavedTeller(),
      settled() {
        tellOfWaiting?.();
        tellOfWaiting = null;
      },
      signal,
    });
  };
  mendFirst()
    .catch(failed)
    .then(() => startKeyring(bus, data))
    .finally(keepFiles)
    .then(async (became) => {
      if (typeof became === "object") {
        console.warn(
          `[linux-desktop] keyring: not started, or it would copy ${became.others.join(", ")}`,
        );
        tellOfOthers(bus, session, became.others, failed);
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
