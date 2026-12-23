// Has systemd run what printing needs, from now on: Arch installs a service and
// leaves it off. It is an administrator's to say, so polkit asks for a password.
import { DBusError, type DBusConnection } from "../dbus/connection.ts";
import { readProperties, text } from "../dbus/objects.ts";
import type { DBusValue } from "../dbus/wire.ts";

const SYSTEMD = "org.freedesktop.systemd1";
/** CUPS starts when somebody prints; Avahi hears the network's printers. */
const UNITS = ["cups.socket", "avahi-daemon.service"];
const STARTED_WITHIN_MS = 15_000;

export async function switchOnPrinting(bus: DBusConnection): Promise<void> {
  const manager = (member: string, signature: string, body: readonly DBusValue[]) =>
    bus.call({
      destination: SYSTEMD,
      path: "/org/freedesktop/systemd1",
      interface: `${SYSTEMD}.Manager`,
      member,
      signature,
      body,
      interactive: true,
      // The user is asked meanwhile.
      timeout: 0,
    });
  try {
    // First: who may do this may do the rest, and is asked once.
    await manager("EnableUnitFiles", "asbb", [UNITS, false, false]);
    await manager("Reload", "", []);
    for (const unit of UNITS) await manager("StartUnit", "ss", [unit, "replace"]);
    // That was answered as soon as it was noted down.
    const until = Date.now() + STARTED_WITHIN_MS;
    for (const unit of UNITS) {
      const path = text((await manager("LoadUnit", "s", [unit]))[0]);
      for (;;) {
        const now = await readProperties(bus, SYSTEMD, path, `${SYSTEMD}.Unit`);
        const state = text(now["ActiveState"]);
        if (state === "active") break;
        if (state === "failed" || Date.now() > until) throw new Error(`${unit} did not start.`);
        await new Promise((next) => setTimeout(next, 200));
      }
    }
  } catch (error) {
    if (!(error instanceof DBusError)) throw error;
    if (/AccessDenied|InteractiveAuthorizationRequired|NotAuthorized/.test(error.code))
      throw new Error("It stays off: an administrator has to allow it.", { cause: error });
    if (/NoSuchUnit|FileNotFound/.test(error.code))
      throw new Error("CUPS or Avahi is not installed.", { cause: error });
    if (/ServiceUnknown/.test(error.code))
      throw new Error("Only a computer with systemd can be told to.", { cause: error });
    throw error;
  }
}
