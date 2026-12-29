// The user's own systemd, over the session bus.
import type { DBusConnection } from "./dbus/connection.ts";
import type { DBusValue } from "./dbus/wire.ts";

/** What systemd says of a unit that is not installed. */
export const NO_SUCH_UNIT = "org.freedesktop.systemd1.NoSuchUnit";

/** Asks something of its manager (`StartUnit`). */
export const systemd = (
  bus: DBusConnection,
  member: string,
  signature: string,
  body: readonly DBusValue[],
) =>
  bus.call({
    destination: "org.freedesktop.systemd1",
    path: "/org/freedesktop/systemd1",
    interface: "org.freedesktop.systemd1.Manager",
    member,
    signature,
    body,
  });
