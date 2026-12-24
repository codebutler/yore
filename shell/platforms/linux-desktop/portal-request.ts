// One request of the portal's: its caller may close it while it is open, and
// is told how it ended.
import {
  DBusError,
  type DBusConnection,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { text } from "../../../sdk/platform/native/linux/dbus/objects.ts";
import type { DBusValue, Variant } from "../../../sdk/platform/native/linux/dbus/wire.ts";

/** How a request ended, as the portal's callers are told. */
export const DONE = 0;
export const CANCELLED = 1;
export const FAILED = 2;

export type PortalAnswer = readonly [number, ReadonlyMap<string, DBusValue | Variant>];
export const NOTHING: ReadonlyMap<string, DBusValue> = new Map();

/** What a caller is told that may not have what it asks for. */
export const refused = (why: string): DBusError =>
  new DBusError("org.freedesktop.DBus.Error.AccessDenied", why);

/** Runs `work` until it answers or is closed; `what` failed is said in the
 *  log. A `DBusError` is the caller's answer. */
export async function runRequest(
  bus: DBusConnection,
  handle: DBusValue | undefined,
  what: string,
  work: (closed: AbortSignal) => Promise<PortalAnswer>,
): Promise<readonly DBusValue[]> {
  const closed = new AbortController();
  // What is taken away need not answer.
  const withdrawn = new Promise<PortalAnswer>((resolve) => {
    closed.signal.addEventListener("abort", () => {
      resolve([CANCELLED, NOTHING]);
    });
  });
  const stop = bus.serve(text(handle), [
    {
      name: "org.freedesktop.impl.portal.Request",
      methods: {
        Close: {
          in: "",
          out: "",
          call() {
            closed.abort();
            return undefined;
          },
        },
      },
    },
  ]);
  try {
    return [...(await Promise.race([work(closed.signal), withdrawn]))];
  } catch (error) {
    if (error instanceof DBusError) throw error;
    console.warn(`[portal] ${what}:`, String(error));
    return [FAILED, NOTHING];
  } finally {
    stop();
  }
}
