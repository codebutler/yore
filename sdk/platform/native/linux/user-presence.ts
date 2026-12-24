// Whether the user is there: logged in, as logind has it. Where they linger,
// their services go on without them, so one that is for their sake asks.
import type { DBusConnection } from "./dbus/connection.ts";
import { readProperties } from "./dbus/objects.ts";

const LOGIN = "org.freedesktop.login1";
const MANAGER = "/org/freedesktop/login1";
/** logind says nothing when a session whose programs go on has lost its
 *  desktop, so it is also asked this often. */
const LOOK_MS = 30_000;
/** A logind that is being replaced is back by then. */
const PATIENCE_MS = 5000;

/** "unknown" while logind does not say. */
export type Presence = "here" | "gone" | "unknown";

export async function readPresence(bus: DBusConnection, uid: number): Promise<Presence> {
  try {
    const path = `${MANAGER}/user/_${String(uid)}`;
    const { State: state } = await readProperties(bus, LOGIN, path, `${LOGIN}.User`);
    if (typeof state !== "string") return "unknown";
    // "lingering", "closing" and "opening" have nobody at a session.
    return state === "active" || state === "online" ? "here" : "gone";
  } catch (error) {
    console.warn("[login] not told whether the user is there:", String(error));
    return "unknown";
  }
}

/** Calls `changed` once, when it is no longer `first`. */
export function followPresence(
  bus: DBusConnection,
  uid: number,
  first: Presence,
  changed: (now: Presence) => void,
  { every = LOOK_MS, patience = PATIENCE_MS } = {},
): () => void {
  let ended = false;
  const over = () => ended;
  let looking = false;
  let again = false;
  const read = async () => {
    const now = await readPresence(bus, uid);
    if (now !== "unknown" || first === "unknown") return now;
    await new Promise((done) => setTimeout(done, patience));
    return readPresence(bus, uid);
  };
  const look = async () => {
    again = true;
    if (looking) return;
    looking = true;
    while (again && !over()) {
      again = false;
      const now = await read();
      if (over() || now === first) continue;
      stop();
      changed(now);
    }
    looking = false;
  };
  const listen = () => void look();
  const timer = setInterval(listen, every);
  const stops = [
    bus.subscribe({ sender: LOGIN, path: MANAGER, interface: `${LOGIN}.Manager` }, listen),
    // A session that is no longer the one on the screen.
    bus.subscribe(
      {
        sender: LOGIN,
        pathNamespace: `${MANAGER}/session`,
        interface: "org.freedesktop.DBus.Properties",
      },
      listen,
    ),
  ];
  const stop = () => {
    ended = true;
    clearInterval(timer);
    for (const each of stops.splice(0)) each();
  };
  listen();
  return stop;
}
