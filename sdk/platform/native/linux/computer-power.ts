// The computer itself, as logind keeps it: whether it can be turned off,
// started again or put to sleep, what stands against that now, and doing it.
import type { ComputerAction } from "../../session.ts";
import type { DBusConnection, DBusCall } from "./dbus/connection.ts";
import { list, readProperties, text } from "./dbus/objects.ts";

const LOGIN = "org.freedesktop.login1";
const MANAGER = { destination: LOGIN, path: "/org/freedesktop/login1" };
/** Goes on in spite of what stands against it (SD_LOGIND_SKIP_INHIBITORS). */
const SKIP_INHIBITORS = 16n;

const METHODS: Readonly<Record<ComputerAction, string>> = {
  shutdown: "PowerOff",
  reboot: "Reboot",
  sleep: "Suspend",
};

/** What stands against it. */
export interface Blocker {
  /** The program, as it calls itself. */
  readonly who: string;
  readonly why: string;
}

const manager = (bus: DBusConnection, call: Omit<DBusCall, "destination" | "path" | "interface">) =>
  bus.call({ ...MANAGER, interface: `${LOGIN}.Manager`, ...call });

/** What this computer can do and its user may: also what a password is asked
 *  for, and what only waits for another program. */
export async function computerActions(bus: DBusConnection): Promise<readonly ComputerAction[]> {
  const asked = (Object.keys(METHODS) as ComputerAction[]).map(async (action) => {
    const [can] = await manager(bus, { member: `Can${METHODS[action]}` });
    return ["na", "no"].includes(text(can)) ? [] : [action];
  });
  return (await Promise.all(asked)).flat();
}

/** Whether the system wants an administrator's password for `action`: others
 *  are logged in, or this user may not alone. */
export async function wantsPassword(bus: DBusConnection, action: ComputerAction): Promise<boolean> {
  const [can] = await manager(bus, { member: `Can${METHODS[action]}` });
  return text(can).startsWith("challenge");
}

/** The programs that hold `action` off, one of each name and reason. Those
 *  that only delay it get their moment from logind. */
export async function blockersOf(
  bus: DBusConnection,
  action: ComputerAction,
): Promise<readonly Blocker[]> {
  return holdersOf(bus, action === "sleep" ? "sleep" : "shutdown", () => true);
}

/** The programs that hold idleness off for user `uid`: that user's and the
 *  system's own, for another's has no say over this one's screen. */
export const idleHolders = (bus: DBusConnection, uid: number): Promise<readonly Blocker[]> =>
  holdersOf(bus, "idle", (of) => of === uid || of === 0);

async function holdersOf(
  bus: DBusConnection,
  wanted: "sleep" | "shutdown" | "idle",
  counts: (uid: number) => boolean,
): Promise<readonly Blocker[]> {
  const [all] = await manager(bus, { member: "ListInhibitors" });
  const found = new Map<string, Blocker>();
  for (const each of list(all)) {
    const entry = list(each);
    const [what, who, why, mode] = entry.map(text);
    const uid = entry[4];
    if (!mode?.startsWith("block") || !what?.split(":").includes(wanted)) continue;
    if (!counts(typeof uid === "number" ? uid : -1)) continue;
    found.set(`${who ?? ""}\n${why ?? ""}`, { who: who || "A program", why: why ?? "" });
  }
  return [...found.values()];
}

/** Does it. The user is asked for a password where the system wants one
 *  (others are logged in, or `despite` what stands against it). */
export async function actOnComputer(
  bus: DBusConnection,
  action: ComputerAction,
  options: { readonly despite?: boolean; readonly alone?: boolean } = {},
): Promise<void> {
  await manager(bus, {
    member: `${METHODS[action]}WithFlags`,
    signature: "t",
    body: [options.despite ? SKIP_INHIBITORS : 0n],
    // Nobody is there to answer when the computer does it by itself.
    ...(options.alone ? {} : { interactive: true, timeout: 0 }),
  });
}

/** Whether this login is the one at the screen: another user may have it. */
export async function isAtTheScreen(bus: DBusConnection): Promise<boolean> {
  const session = await readProperties(
    bus,
    LOGIN,
    "/org/freedesktop/login1/session/auto",
    `${LOGIN}.Session`,
  );
  return session["Active"] !== false;
}
