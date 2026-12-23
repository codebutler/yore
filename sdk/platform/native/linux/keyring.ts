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
import { list, readProperties, text } from "./dbus/objects.ts";
import { SECRETS, SECRETS_PATH } from "./secret-service.ts";

const BUS = "org.freedesktop.DBus";
const UNIT = "oo7-daemon.service";
export const KEYRING_PROGRAM = "oo7-daemon";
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

/** Has oo7 started, unless passwords are kept here some other way. Says what
 *  became of it. */
export async function startKeyring(
  bus: DBusConnection,
  data: string,
): Promise<"started" | "running" | "another" | { readonly others: readonly string[] }> {
  const ask = async (member: string, signature = "", body: readonly string[] = []) =>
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
  if ((await ask("NameHasOwner", "s", [SECRETS])) === true) return "running";
  // The bus starts it for the first program that asks.
  if (list(await ask("ListActivatableNames")).includes(SECRETS)) return "another";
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

/** Whether oo7 asks for the password of a login keyring that never had one:
 *  it says "unlock", takes whatever comes, and keeps it from then on. */
export async function asksForFirstPassword(bus: DBusConnection, data: string): Promise<boolean> {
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
