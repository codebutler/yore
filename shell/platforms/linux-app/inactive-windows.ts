// That a window of this program is to leave the keyboard where it is, told to
// the desktop by its title before the window is there.
import type { DBusConnection } from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { askDesktop } from "../../../sdk/platform/native/linux/desktop-bus.ts";
import type { InactiveWindowHost } from "../../../sdk/platform/inactive-windows.ts";

export function linuxInactiveWindows(
  bus: () => Promise<Pick<DBusConnection, "call">>,
): InactiveWindowHost {
  return {
    async announce(title) {
      try {
        await askDesktop((await bus()) as DBusConnection, "OpenInactive", "s", [title]);
      } catch {
        // Another desktop does not know of it, and has its own rules.
      }
    },
  };
}
