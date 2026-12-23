// Who keeps the screen on, asked of the desktop.
import {
  connectDBus,
  sessionBusAddress,
  type DBusConnection,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  DESKTOP_BUS,
  DESKTOP_PATH,
  screenHolders,
} from "../../../../sdk/platform/native/linux/desktop-bus.ts";
import { bindScreenHoldersHost } from "../../../../sdk/platform/screen-holders.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";

const bindHolders: SingleAppBinding = () => {
  let bus: Promise<DBusConnection> | null = null;
  const connection = () => (bus ??= connectDBus(sessionBusAddress()));
  const listeners = new Set<() => void>();
  let heard = false;
  const unbind = bindSeam("bindScreenHoldersHost", () =>
    bindScreenHoldersHost({
      read: async () => screenHolders(await connection()),
      subscribe(changed) {
        listeners.add(changed);
        if (!heard) {
          heard = true;
          connection().then(
            (made) =>
              made.subscribe(
                { path: DESKTOP_PATH, interface: DESKTOP_BUS, member: "ScreenHoldersChanged" },
                () => {
                  for (const listener of listeners) listener();
                },
              ),
            () => {},
          );
        }
        return () => {
          listeners.delete(changed);
        };
      },
    }),
  );
  return () => {
    unbind();
    bus?.then(
      (made) => {
        made.close();
      },
      () => {},
    );
  };
};
export default bindHolders;
