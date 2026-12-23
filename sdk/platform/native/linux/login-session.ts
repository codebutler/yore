// This login, as logind keeps it: asked to lock (`loginctl lock-session`, a
// laptop's lid), told before the computer sleeps, which waits until the screen
// is locked, and whether a program keeps it from being taken for idle.
import { spawn, type ChildProcess } from "node:child_process";
import type { DBusConnection } from "./dbus/connection.ts";
import { readProperties, text } from "./dbus/objects.ts";

const LOGIN = "org.freedesktop.login1";
const MANAGER = "/org/freedesktop/login1";

export interface LoginSession {
  /** Tells logind whether the screen is locked. */
  setLocked(locked: boolean): void;
  dispose(): void;
}

/** The session's object, "" when logind knows of none. Started outside its
 *  session (a user's service) or without its id, a program is still in the
 *  one on the user's screen, which "auto" is. */
async function sessionPath(bus: DBusConnection, id: string): Promise<string> {
  let why: unknown;
  for (const each of new Set([id || "auto", "auto"]))
    try {
      const [found] = await bus.call({
        destination: LOGIN,
        path: MANAGER,
        interface: `${LOGIN}.Manager`,
        member: "GetSession",
        signature: "s",
        body: [each],
      });
      return text(found);
    } catch (error) {
      why = error;
    }
  console.warn("[login] no session to follow:", String(why));
  return "";
}

/** Without a session it still locks before the computer sleeps. */
export async function followLoginSession(
  bus: DBusConnection,
  options: {
    /** The session's id (`XDG_SESSION_ID`), "" when it is not known. */
    readonly id: string;
    readonly lock: () => void;
    readonly unlock: () => void;
    /** Locks before the computer sleeps; it does once this resolves. */
    readonly sleeping: () => Promise<void>;
    /** It has slept, and is awake again. */
    readonly awake: () => void;
    /** Whether a program holds idleness off (`systemd-inhibit --what=idle`). */
    readonly idleHeld: (held: boolean) => void;
  },
): Promise<LoginSession> {
  const path = await sessionPath(bus, options.id);
  // logind lets the computer sleep when this process ends. (A lock it hands
  // out itself is an open file, which its own tool holds for us.)
  let held: ChildProcess | null = null;
  let disposed = false;
  const hold = () => {
    if (held || disposed) return;
    const child = spawn(
      "systemd-inhibit",
      ["--what=sleep", "--mode=delay", "--who=Yore", "--why=Locking the screen", "cat"],
      { stdio: ["pipe", "ignore", "ignore"] },
    );
    child.on("error", () => {});
    child.on("exit", () => {
      if (held === child) held = null;
    });
    held = child;
  };
  const release = () => {
    const child = held;
    held = null;
    child?.stdin?.end();
  };
  const session = { sender: LOGIN, path, interface: `${LOGIN}.Session` };
  const stops = [
    // With no session these would hear every other one's.
    ...(path
      ? [
          bus.subscribe({ ...session, member: "Lock" }, options.lock),
          bus.subscribe({ ...session, member: "Unlock" }, options.unlock),
        ]
      : []),
    bus.subscribe(
      { sender: LOGIN, path: MANAGER, interface: `${LOGIN}.Manager`, member: "PrepareForSleep" },
      ({ body }) => {
        if (body?.[0] === true) options.sleeping().then(release, release);
        else {
          hold();
          options.awake();
        }
      },
    ),
  ];
  hold();
  let kept = false;
  const lookIdle = () => {
    readProperties(bus, LOGIN, MANAGER, `${LOGIN}.Manager`).then(
      (all) => {
        const on = [all["BlockInhibited"], all["BlockWeakInhibited"]].some((what) =>
          text(what).split(":").includes("idle"),
        );
        if (disposed || on === kept) return;
        kept = on;
        options.idleHeld(on);
      },
      () => {},
    );
  };
  stops.push(
    bus.subscribe(
      { sender: LOGIN, path: MANAGER, interface: "org.freedesktop.DBus.Properties" },
      lookIdle,
    ),
  );
  lookIdle();
  return {
    setLocked(locked) {
      if (!path) return;
      bus
        .call({
          destination: LOGIN,
          path,
          interface: `${LOGIN}.Session`,
          member: "SetLockedHint",
          signature: "b",
          body: [locked],
        })
        .catch(() => {});
    },
    dispose() {
      disposed = true;
      release();
      for (const stop of stops) stop();
    },
  };
}
