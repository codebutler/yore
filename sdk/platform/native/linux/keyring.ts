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
import type { DBusConnection } from "./dbus/connection.ts";
import { busPeer } from "./bus-peer.ts";
import { list, readProperties, text } from "./dbus/objects.ts";
import type { SecretAsker } from "./secret-prompter.ts";
import {
  SECRETS,
  SECRETS_PATH,
  type SecretCollection,
  type SecretService,
} from "./secret-service.ts";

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

/** The login keyring, when it holds something and the login left it locked.
 *  Waits for the keyring to come; null for any other than those above, which
 *  ask in their own ways. */
export async function lockedAfterLogin(
  bus: DBusConnection,
  secrets: Pick<SecretService, "collections">,
  { wait, proc }: { readonly wait: (ms: number) => Promise<void>; readonly proc?: string },
): Promise<SecretCollection | null> {
  let here = false;
  for (let tries = 0; !here && tries < COMES_TRIES; tries++) {
    if (tries) await wait(COMES_MS);
    here = (await askBus(bus, "NameHasOwner", "s", [SECRETS])) === true;
  }
  if (!here || !(await knownKeeper(bus, proc))) return null;
  if (!(await lockedLogin(secrets))) return null;
  // It may still be unlocking it.
  await wait(UNLOCKS_MS);
  return await lockedLogin(secrets);
}

/** The login keyring, when it is locked and holds something. */
export const lockedLogin = async (
  secrets: Pick<SecretService, "collections">,
): Promise<SecretCollection | null> =>
  (await secrets.collections()).find(
    ({ path, locked, size }) => path === LOGIN && locked && size > 0,
  ) ?? null;

/** Whether one of those keyrings keeps the session's passwords now. */
export async function knownKeeper(bus: DBusConnection, proc?: string): Promise<boolean> {
  const owner = await askBus(bus, "GetNameOwner", "s", [SECRETS]).then(text, () => "");
  return owner !== "" && (await identifyAsker(bus, owner, proc)).keyring;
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

/** Has oo7 started, unless passwords are kept here some other way. Says what
 *  became of it. */
export async function startKeyring(
  bus: DBusConnection,
  data: string,
): Promise<"started" | "running" | "another" | { readonly others: readonly string[] }> {
  if ((await askBus(bus, "NameHasOwner", "s", [SECRETS])) === true) return "running";
  // The bus starts it for the first program that asks.
  if (list(await askBus(bus, "ListActivatableNames")).includes(SECRETS)) return "another";
  const others = othersKeyrings(data);
  if (others.length) return { others };
  await bus.call({
    destination: "org.freedesktop.systemd1",
    path: "/org/freedesktop/systemd1",
    interface: "org.freedesktop.systemd1.Manager",
    member: "StartUnit",
    signature: "ss",
    body: [UNIT, "replace"],
  });
  return "started";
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
