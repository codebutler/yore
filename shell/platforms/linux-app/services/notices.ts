// What programs have told the user, asked of the desktop.
import {
  connectDBus,
  sessionBusAddress,
  type DBusConnection,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  clearNotices,
  DESKTOP_BUS,
  DESKTOP_PATH,
  readNotices,
} from "../../../../sdk/platform/native/linux/desktop-bus.ts";
import { bindNoticesHost } from "../../../../sdk/platform/notices.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";

const bindNotices: SingleAppBinding = () => {
  let bus: Promise<DBusConnection> | null = null;
  const connection = () => (bus ??= connectDBus(sessionBusAddress()));
  const unbind = bindSeam("bindNoticesHost", () =>
    bindNoticesHost({
      read: async () => readNotices(await connection()),
      clear: async () => clearNotices(await connection()),
      subscribe(changed) {
        let stop = () => {};
        let stopped = false;
        connection().then(
          (made) => {
            if (stopped) return;
            stop = made.subscribe(
              { path: DESKTOP_PATH, interface: DESKTOP_BUS, member: "NoticesChanged" },
              changed,
            );
          },
          () => {},
        );
        return () => {
          stopped = true;
          stop();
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
export default bindNotices;
