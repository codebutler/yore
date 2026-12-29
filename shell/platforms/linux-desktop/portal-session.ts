// The sessions of the portal's callers: each an object of ours on the bus, which
// either side ends. One may be of two interfaces: a program that uses the
// desktop and sees it too has one session for both.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { nameOwner, text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import { refused } from "./portal-request.ts";

const BUS = "org.freedesktop.DBus";
const SESSION = "org.freedesktop.impl.portal.Session";
/** The portal itself, which speaks for the programs. */
const FRONTEND = "org.freedesktop.portal.Desktop";

/** Rejects unless `sender` is the portal: any other could name whatever
 *  program it liked. Resolves to the sender. */
export async function fromPortal(bus: DBusConnection, sender: string | undefined): Promise<string> {
  if (!sender || (await nameOwner(bus, FRONTEND)) !== sender)
    throw refused("Only the portal may ask");
  return sender;
}

export interface PortalSession {
  readonly path: string;
  /** The program, as the portal knows it; "" when it does not. */
  readonly app: string;
  readonly ended: AbortSignal;
  /** Ends it, and the program hears so. */
  close(): void;
}

export interface PortalSessions {
  /** Null when there is one of that name. */
  open(path: string, app: string): PortalSession | null;
  get(path: string): PortalSession | undefined;
  dispose(): void;
}

export function createPortalSessions(bus: DBusConnection): PortalSessions {
  const sessions = new Map<string, PortalSession>();
  /** What ends each, without a word to its program. */
  const ends = new Set<() => void>();
  // Without the portal nobody would end them any more.
  const unfollow = bus.subscribe(
    { sender: BUS, interface: BUS, member: "NameOwnerChanged" },
    ({ body = [] }) => {
      const [name, before] = body.map(text);
      if (name === FRONTEND && before)
        for (const session of Array.from(sessions.values())) session.close();
    },
  );
  return {
    open(path, app) {
      if (sessions.has(path)) return null;
      const ended = new AbortController();
      const end = () => {
        if (!ends.delete(end)) return;
        sessions.delete(path);
        stop();
        ended.abort();
      };
      const stop = bus.serve(path, [
        {
          name: SESSION,
          properties: { version: { signature: "u", read: () => 1 } },
          signals: { Closed: "" },
          methods: {
            Close: {
              in: "",
              out: "",
              call() {
                end();
                return undefined;
              },
            },
          },
        },
      ]);
      ends.add(end);
      const session: PortalSession = {
        path,
        app,
        ended: ended.signal,
        close() {
          if (ended.signal.aborted) return;
          bus.emit(path, SESSION, "Closed");
          end();
        },
      };
      sessions.set(path, session);
      return session;
    },
    get: (path) => sessions.get(path),
    dispose() {
      unfollow();
      for (const end of Array.from(ends)) end();
    },
  };
}
