// This login, as logind keeps it: asked to lock (`loginctl lock-session`, a
// laptop's lid), and told before the computer sleeps, which waits until the
// screen is locked.
import { spawn, type ChildProcess } from "node:child_process";
import type { DBusConnection } from "./dbus/connection.ts";
import { text } from "./dbus/objects.ts";

const LOGIN = "org.freedesktop.login1";
const MANAGER = "/org/freedesktop/login1";

export interface LoginSession {
  /** Tells logind whether the screen is locked. */
  setLocked(locked: boolean): void;
  dispose(): void;
}

export async function followLoginSession(
  bus: DBusConnection,
  options: {
    /** The session's id (`XDG_SESSION_ID`). */
    readonly id: string;
    readonly lock: () => void;
    readonly unlock: () => void;
    /** Locks before the computer sleeps; it does once this resolves. */
    readonly sleeping: () => Promise<void>;
  },
): Promise<LoginSession> {
  const [found] = await bus.call({
    destination: LOGIN,
    path: MANAGER,
    interface: `${LOGIN}.Manager`,
    member: "GetSession",
    signature: "s",
    body: [options.id],
  });
  const path = text(found);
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
    bus.subscribe({ ...session, member: "Lock" }, options.lock),
    bus.subscribe({ ...session, member: "Unlock" }, options.unlock),
    bus.subscribe(
      { sender: LOGIN, path: MANAGER, interface: `${LOGIN}.Manager`, member: "PrepareForSleep" },
      ({ body }) => {
        if (body?.[0] === true) options.sleeping().then(release, release);
        else hold();
      },
    ),
  ];
  hold();
  return {
    setLocked(locked) {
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
