// Whether the user is there: at a seat of this computer, as logind has it. Where
// they linger, their services go on without them, so one that is for their sake
// asks. A login from afar does not count: logind tells a person's from a copying
// script's in nothing. Nor does cron's.
import type { DBusConnection } from "./dbus/connection.ts";
import { list, readProperties, text, type Properties } from "./dbus/objects.ts";

const LOGIN = "org.freedesktop.login1";
const MANAGER = "/org/freedesktop/login1";
/** logind says nothing when a session whose programs go on has lost its
 *  desktop, so it is also asked this often. */
const LOOK_MS = 30_000;
/** A logind that is being replaced is back by then. */
const PATIENCE_MS = 5000;

/** "unknown" while logind does not say. */
export type Presence = "here" | "gone" | "unknown";

/** Also one that another user's is in front of, or that is locked. */
const atSeat = ({ Seat: seat, Class: kind, State: state }: Properties) =>
  text(list(seat)[0]) !== "" &&
  text(kind).startsWith("user") &&
  // "closing" has only programs left, and "opening" nobody yet.
  (state === "active" || state === "online");

export async function readPresence(bus: DBusConnection, uid: number): Promise<Presence> {
  try {
    const path = `${MANAGER}/user/_${String(uid)}`;
    const { Sessions: sessions } = await readProperties(bus, LOGIN, path, `${LOGIN}.User`);
    if (!Array.isArray(sessions)) return "unknown";
    for (const [, session] of sessions.map(list))
      if (atSeat(await readProperties(bus, LOGIN, text(session), `${LOGIN}.Session`)))
        return "here";
    return "gone";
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
