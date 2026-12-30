// What Yore's programs ask of the desktop they run on, over the session bus
// (`computer.yore.Desktop`): leave to bring a window forward, given on by the
// program the user is in to the one it starts. On another desktop nobody
// answers, and its own rules decide.
import type { DBusConnection } from "./dbus/connection.ts";
import type { DBusValue } from "./dbus/wire.ts";
import type { Notice } from "../../notices.ts";
import type { ScreenHolder } from "../../screen-holders.ts";
import { list, number, text } from "./dbus/objects.ts";

export const DESKTOP_BUS = "computer.yore.Desktop";
export const DESKTOP_PATH = "/computer/yore/Desktop";

/** The process at the other end of the bus name `sender`. */
export async function senderPid(bus: DBusConnection, sender: string | undefined): Promise<number> {
  if (!sender) return 0;
  const [pid] = await bus.call({
    destination: "org.freedesktop.DBus",
    path: "/org/freedesktop/DBus",
    interface: "org.freedesktop.DBus",
    member: "GetConnectionUnixProcessID",
    signature: "s",
    body: [sender],
  });
  return number(pid);
}

/** Whether a service runs. (Asking the service itself may start it.) */
export async function isOnBus(bus: DBusConnection, name: string): Promise<boolean> {
  const [there] = await bus.call({
    destination: "org.freedesktop.DBus",
    path: "/org/freedesktop/DBus",
    interface: "org.freedesktop.DBus",
    member: "NameHasOwner",
    signature: "s",
    body: [name],
  });
  return there === true;
}

/** The process of the desktop; 0 on another. */
export const desktopPid = async (bus: DBusConnection): Promise<number> =>
  (await isOnBus(bus, DESKTOP_BUS)) ? senderPid(bus, DESKTOP_BUS) : 0;

/** A token for a program about to be started; "" when this program is not the
 *  one the user is in, or the desktop is another. */
export async function requestActivationToken(bus: DBusConnection): Promise<string> {
  try {
    const [token] = await bus.call({
      destination: DESKTOP_BUS,
      path: DESKTOP_PATH,
      interface: DESKTOP_BUS,
      member: "ActivationToken",
    });
    return text(token);
  } catch {
    return "";
  }
}

/** Asks something of the desktop that has no answer, or a yes or no. */
export async function askDesktop(
  bus: DBusConnection,
  member:
    | "AskPermission"
    | "ClaimVisit"
    | "ForgetCopied"
    | "GroupWindow"
    | "KeepPrivate"
    | "Lock"
    | "OpenInactive"
    | "PlaySaver"
    | "Restart"
    | "Run",
  signature = "",
  body: readonly DBusValue[] = [],
): Promise<boolean> {
  const [answer] = await bus.call({
    destination: DESKTOP_BUS,
    path: DESKTOP_PATH,
    interface: DESKTOP_BUS,
    member,
    signature,
    body,
  });
  return answer === true;
}

/** The largest a menu may be. */
export interface PopupRoom {
  readonly width: number;
  readonly height: number;
}

/** What the taskbar and the panels leave on every monitor, so a menu that fits
 *  it fits wherever its window is. `RoomChanged` says to ask again. */
export async function popupRoom(bus: DBusConnection): Promise<PopupRoom> {
  const [width, height] = await bus.call({
    destination: DESKTOP_BUS,
    path: DESKTOP_PATH,
    interface: DESKTOP_BUS,
    member: "PopupRoom",
  });
  return { width: number(width), height: number(height) };
}

/** The programs that keep the screen on, as the desktop counts them. */
export async function screenHolders(bus: DBusConnection): Promise<readonly ScreenHolder[]> {
  const [all] = await bus.call({
    destination: DESKTOP_BUS,
    path: DESKTOP_PATH,
    interface: DESKTOP_BUS,
    member: "ScreenHolders",
  });
  return list(all).map((each) => {
    const [who = "", why = ""] = list(each).map(text);
    return { who, why };
  });
}

/** What programs have told the user, the newest first. */
export async function readNotices(bus: DBusConnection): Promise<readonly Notice[]> {
  const [all] = await bus.call({
    destination: DESKTOP_BUS,
    path: DESKTOP_PATH,
    interface: DESKTOP_BUS,
    member: "Notices",
  });
  return list(all).map((each) => {
    const [id, program, programName, title, words, at, shown] = list(each);
    return {
      id: number(id),
      program: text(program),
      programName: text(programName),
      title: text(title),
      text: text(words),
      at: number(at),
      shown: shown === true,
    };
  });
}

export async function clearNotices(bus: DBusConnection): Promise<void> {
  await bus.call({
    destination: DESKTOP_BUS,
    path: DESKTOP_PATH,
    interface: DESKTOP_BUS,
    member: "ClearNotices",
  });
}

/** Brings this program's window forward, and the next it opens, with the
 *  token of who asked for it. */
export async function raiseWithToken(bus: DBusConnection, token: string): Promise<void> {
  if (!token) return;
  await bus
    .call({
      destination: DESKTOP_BUS,
      path: DESKTOP_PATH,
      interface: DESKTOP_BUS,
      member: "Raise",
      signature: "s",
      body: [token],
    })
    .catch(() => {});
}
