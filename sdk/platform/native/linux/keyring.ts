// The program that keeps other programs' passwords (`org.freedesktop.secrets`):
// oo7, where the computer has no other. It comes with no way for the bus to
// start it, so the desktop does, with systemd.
//
// Another keyring stays as it is. oo7 copies what GNOME Keyring and KWallet
// kept, as it starts and as it is unlocked, so it is not started where they
// have kept anything it has not copied: that is for the user to decide
// (docs/linux-desktop.md).
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { errorText } from "../../../std/errors.ts";
import type { SecretCollection } from "../../secrets.ts";
import type { DBusConnection } from "./dbus/connection.ts";
import { busPeer, processStart } from "./bus-peer.ts";
import { isFileOf, type KeyringGuard } from "./keyring-files.ts";
import { list, readProperties, text } from "./dbus/objects.ts";
import type { SecretAsker } from "./secret-prompter.ts";
import { SECRETS, SECRETS_PATH, type PasswordTaker, type SecretService } from "./secret-service.ts";
import { systemd } from "./systemd.ts";

const BUS = "org.freedesktop.DBus";
const UNIT = "oo7-daemon.service";
const OO7 = "/usr/lib/oo7-daemon";
/** The keyrings that ask through a prompter, by their whole paths: a program
 *  can have any name, and only root puts one there. */
const KEEPERS: ReadonlySet<string> = new Set([OO7, "/usr/bin/gnome-keyring-daemon"]);
/** How often, and after how long each time, to look whether it has come. */
const COMES_TRIES = 40;
const COMES_MS = 500;
const UNLOCKS_MS = 1500;
const LOGIN = `${SECRETS_PATH}/collection/login`;

const named = (folder: string, ending: string) => {
  try {
    return readdirSync(folder)
      .filter((name) => name.endsWith(ending))
      .map((name) => join(folder, name));
  } catch {
    return [];
  }
};

/** Another keyring's files, below the user's data folder `data`, that oo7
 *  would copy. */
export function othersKeyrings(data: string): string[] {
  return [
    ...named(join(data, "keyrings"), ".keyring"),
    ...named(join(data, "kwalletd"), ".kwl"),
  ].filter((file) => !existsSync(`${file}.migrated`));
}

/** Who asks for a password: the keyring is the one that answers for the
 *  session's passwords on the bus and is the file a package installed. */
export async function identifyAsker(
  bus: DBusConnection,
  sender: string,
  proc?: string,
): Promise<SecretAsker> {
  const peer = await busPeer(bus, sender, proc);
  // After the process, which has to have been there to have the name.
  const owner = await askBus(bus, "GetNameOwner", "s", [SECRETS]).then(text, () => "");
  return {
    keyring: peer !== null && peer.installed && KEEPERS.has(peer.program) && owner === sender,
    program: peer?.program ?? "",
    process: peer?.process ?? "",
  };
}

/** Whether the login left its password for the keyring, which oo7 takes as it
 *  starts (its PAM module): asked before that. `runtime` is the user's. */
export const loginGavePassword = (runtime: string): boolean =>
  existsSync(join(runtime, "oo7-daemon-login.sock"));

/** Who keeps the login keyring, when that holds something and the login left
 *  it locked. Waits for the keyring to come; null for any other than those
 *  above, which ask in their own ways. */
export async function lockedAfterLogin(
  bus: DBusConnection,
  secrets: Pick<SecretService, "collections">,
  wait: (ms: number) => Promise<void>,
  identify?: (sender: string) => Promise<SecretAsker>,
): Promise<PasswordTaker | null> {
  let here = false;
  for (let tries = 0; !here && tries < COMES_TRIES; tries++) {
    if (tries) await wait(COMES_MS);
    here = await hasKeyring(bus);
  }
  const keyring = here ? await knownKeyring(bus, identify) : null;
  if (!keyring || !(await lockedLogin(secrets))) return null;
  // It may still be unlocking it.
  await wait(UNLOCKS_MS);
  return (await lockedLogin(secrets)) && keyring;
}

/** The login keyring, when it is locked and holds something. */
export const lockedLogin = async (
  secrets: Pick<SecretService, "collections">,
): Promise<SecretCollection | null> =>
  (await secrets.collections()).find(
    ({ path, locked, size }) => path === LOGIN && locked && size > 0,
  ) ?? null;

/** Whether `sender` is still the keyring that `before` was: asked right before
 *  a password goes to it. The user answered whom they were told of, and a
 *  process number can pass from one program to another. */
export async function stillKeyring(
  identify: (sender: string) => Promise<SecretAsker>,
  sender: string,
  before: SecretAsker,
): Promise<boolean> {
  const now = await identify(sender);
  return now.keyring && now.process === before.process;
}

/** The keyring that keeps the session's passwords now, to be told one; null
 *  when it is none of those above. */
export async function knownKeyring(
  bus: DBusConnection,
  identify = (sender: string) => identifyAsker(bus, sender),
): Promise<PasswordTaker | null> {
  const name = await askBus(bus, "GetNameOwner", "s", [SECRETS]).then(text, () => "");
  if (!name) return null;
  const before = await identify(name);
  return before.keyring
    ? {
        name,
        still: () => stillKeyring(identify, name, before),
        isOo7: before.program === OO7,
        startedAt: processStart(before.process),
      }
    : null;
}

/** An error's own words, without the D-Bus names before them. */
export const reasonOf = (error: unknown): string =>
  errorText(error).replace(/^(?:[\w.]+\.[\w.]+: )+/, "");

/** Has a keyring write all it has. It does so for any change: one password's
 *  name is set to what it is. */
export async function saveKeyringAgain(
  secrets: Pick<SecretService, "collections" | "items" | "rename">,
  file: string,
): Promise<"asked" | "locked" | "nothing"> {
  // All of them: one that could not be read just now is not one it has not.
  const keyring = (await secrets.collections({ all: true })).find(({ path }) =>
    isFileOf(file, path),
  );
  if (!keyring?.size) return "nothing";
  if (keyring.locked) return "locked";
  const items = await secrets.items(keyring.path);
  // It is said to be saved now, so it had better be the last one that was.
  const [last] = items.sort((a, b) => b.modified - a.modified);
  if (!last) throw new Error("The keyring does not say what it has");
  await secrets.rename(last.path, last.label);
  return "asked";
}

/** What a keyring is saved again with, and what a new password takes. */
export type PasswordChanger = Pick<
  SecretService,
  "lock" | "unlockWith" | "changeWith" | "collections" | "items" | "rename"
>;

/** Whether all that oo7 has of the collection at `path` is on the disk now
 *  (`KeyringGuard.settle`). Started again, or given a wrong password, it goes on
 *  with what the file has. */
export async function settleKeyring(
  secrets: Pick<SecretService, "collections" | "items" | "rename">,
  files: KeyringGuard,
  { isOo7, startedAt }: PasswordTaker,
  path: string,
): Promise<boolean> {
  if (isOo7) return files.settle(path, startedAt ?? 0, (name) => saveKeyringAgain(secrets, name));
  files.room();
  return true;
}

/** Unlocks the collection at `path` with its password, and asks nobody; false
 *  when that is not its password. A wrong one costs nothing (`wouldLose`), and
 *  one of which that cannot be said does not go to the keyring: rejects then,
 *  as `UncheckedPassword`. */
export async function unlockKeyring(
  secrets: Pick<SecretService, "unlockWith">,
  files: Pick<KeyringGuard, "wouldLose">,
  keyring: PasswordTaker,
  path: string,
  password: Uint8Array,
): Promise<boolean> {
  const lost = keyring.isOo7
    ? await files.wouldLose(path, keyring.startedAt ?? 0, password)
    : "nothing";
  if (lost === "unknown") throw new UncheckedPassword();
  return lost === "nothing" && (await secrets.unlockWith(keyring, path, password));
}

/** Whether a password is right cannot be told before the keyring has it. Asked
 *  by the keyring itself (`unlock`) it is no danger: oo7 tries that one first. */
export class UncheckedPassword extends Error {
  constructor() {
    super("Your passwords are locked. Unlock them, then try again.");
  }
}

/** Gives a collection another password; `from` has just opened it. What went
 *  wrong is said with which of the two opens it now, and `opens` is that one:
 *  null when it is not known. Nothing went wrong only when the keyring's file
 *  has the new one. */
export async function changeKeyringPassword(
  secrets: PasswordChanger,
  files: KeyringGuard,
  keyring: PasswordTaker,
  renewed: () => Promise<PasswordTaker | null>,
  path: string,
  from: Uint8Array,
  to: Uint8Array,
): Promise<{ readonly opens: Uint8Array | null; readonly problem: string }> {
  // A change that fails has oo7 start again.
  try {
    if (!(await settleKeyring(secrets, files, keyring, path)))
      throw new Error("Your passwords are locked. Unlock them, then try again.");
  } catch (error) {
    return { opens: from, problem: errorText(error) };
  }
  let fault = "";
  try {
    await secrets.changeWith(keyring, path, from, to);
    if (!keyring.isOo7) return { opens: to, problem: "" };
    if (await files.opens(path, to)) {
      try {
        files.forgetOlder(path);
      } catch (error) {
        console.warn("[keyring] an older copy stays:", String(error));
      }
      return { opens: to, problem: "" };
    }
  } catch (error) {
    fault = reasonOf(error);
  }
  const canStartAgain = () => files.mend(path, keyring.startedAt ?? 0);
  const opens = await opening(secrets, canStartAgain, renewed, path, [from, to]).catch(
    (error: unknown) => {
      console.warn("[keyring] after a change that failed:", String(error));
      return null;
    },
  );
  if (opens === to && !fault) return { opens, problem: "" };
  const which =
    opens === from
      ? "The password wasn’t changed. Use the old one."
      : opens
        ? "The password was changed, with an error. Use the new one."
        : "The password may not have changed. Try the old one first, then the new one.";
  return { opens, problem: `${which} ${fault}`.trim() };
}

/** Which of `passwords` opens it, as it is on the disk. */
async function opening(
  secrets: Pick<SecretService, "lock" | "unlockWith">,
  canStartAgain: () => Promise<boolean>,
  renewed: () => Promise<PasswordTaker | null>,
  path: string,
  passwords: readonly Uint8Array[],
): Promise<Uint8Array | null> {
  // It would not come back with a broken file, and has in memory what is lost.
  if (!(await canStartAgain())) return null;
  const keyring = await renewed();
  if (!keyring) return null;
  // An open one takes any.
  await secrets.lock([path]);
  for (const each of passwords) if (await secrets.unlockWith(keyring, path, each)) return each;
  return null;
}

/** The keyring, with what is on the disk and nothing else. oo7 is started again
 *  for that: when it cannot write a new password it keeps that one in memory,
 *  and its next lock and unlock with the old one break it (0.7.1). Null when
 *  it did not come back, or is run by something else than its unit. */
export async function renewedKeyring(
  bus: DBusConnection,
  wait: (ms: number) => Promise<void>,
  identify = (sender: string) => identifyAsker(bus, sender),
): Promise<PasswordTaker | null> {
  const before = await knownKeyring(bus, identify);
  if (before && (await identify(before.name)).program !== OO7) return before;
  await systemd(bus, "RestartUnit", "ss", [UNIT, "replace"]);
  for (let tries = 0; tries < COMES_TRIES; tries++) {
    const now = await knownKeyring(bus, identify);
    if (now && now.name !== before?.name) return now;
    await wait(COMES_MS);
  }
  return null;
}

const askBus = async (
  bus: DBusConnection,
  member: string,
  signature = "",
  body: readonly string[] = [],
) =>
  (
    await bus.call({
      destination: BUS,
      path: "/org/freedesktop/DBus",
      interface: BUS,
      member,
      signature,
      body,
    })
  )[0];

/** Whether somebody keeps the session's passwords now. */
export const hasKeyring = async (bus: DBusConnection): Promise<boolean> =>
  (await askBus(bus, "NameHasOwner", "s", [SECRETS])) === true;

/** Has oo7 started, unless passwords are kept here some other way. Says what
 *  became of it. */
export async function startKeyring(
  bus: DBusConnection,
  data: string,
): Promise<"started" | "running" | "another" | { readonly others: readonly string[] }> {
  if (await hasKeyring(bus)) return "running";
  // The bus starts it for the first program that asks.
  if (list(await askBus(bus, "ListActivatableNames")).includes(SECRETS)) return "another";
  const others = othersKeyrings(data);
  if (others.length) return { others };
  // One that failed at a broken file, which is mended, may have failed too often.
  await systemd(bus, "ResetFailedUnit", "s", [UNIT]).catch(() => {});
  await systemd(bus, "StartUnit", "ss", [UNIT, "replace"]);
  return "started";
}

/** Has oo7 started now and at every login, whatever others kept: the user
 *  wants that copied (`systemctl --user enable --now`). */
export async function enableKeyring(bus: DBusConnection): Promise<void> {
  await systemd(bus, "EnableUnitFiles", "asbb", [[UNIT], false, false]);
  await systemd(bus, "Reload", "", []);
  await systemd(bus, "StartUnit", "ss", [UNIT, "replace"]);
}

/** Whether `asker` is oo7 asking for the password of a login keyring that
 *  never had one: it says "unlock", takes whatever comes, and keeps it from
 *  then on. */
export async function asksForFirstPassword(
  bus: DBusConnection,
  data: string,
  asker: SecretAsker,
): Promise<boolean> {
  if (!asker.keyring || asker.program !== OO7) return false;
  if (existsSync(join(data, "keyrings/v1/login.keyring"))) return false;
  const service = await readProperties(
    bus,
    SECRETS,
    SECRETS_PATH,
    "org.freedesktop.Secret.Service",
  );
  const locked = await Promise.all(
    list(service["Collections"]).map(async (path) => {
      const collection = await readProperties(
        bus,
        SECRETS,
        text(path),
        "org.freedesktop.Secret.Collection",
      );
      return collection["Locked"] === true ? [text(path)] : [];
    }),
  );
  // The question does not say which it is about, so it has to be the only one.
  const all = locked.flat();
  return all.length === 1 && all[0] === LOGIN;
}
