// The computer's updates, for the window that shows them (Software Update).
import { homedir } from "node:os";
import {
  connectDBus,
  sessionBusAddress,
  systemBusAddress,
  type DBusConnection,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { linuxUpdates } from "../../../../sdk/platform/native/linux/updates.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { bindSystemUpdatesHost } from "../../../../sdk/platform/system-updates.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";

const bindUpdates: SingleAppBinding = () => {
  const opened: Promise<DBusConnection>[] = [];
  const once = (address: () => string) => {
    let bus: Promise<DBusConnection> | null = null;
    return () => {
      if (!bus) opened.push((bus = connectDBus(address())));
      return bus;
    };
  };
  const updates = linuxUpdates({
    system: once(systemBusAddress),
    session: once(sessionBusAddress),
    cache: xdgFolders(process.env, homedir()).cache,
    // The desktop does that.
    daily: false,
  });
  const unbind = bindSeam("bindSystemUpdatesHost", () => bindSystemUpdatesHost(updates));
  return () => {
    unbind();
    updates?.dispose();
    for (const bus of opened)
      bus.then(
        (made) => {
          made.close();
        },
        () => {},
      );
  };
};
export default bindUpdates;
