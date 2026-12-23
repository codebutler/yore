// What programs have told the user, asked of the desktop.
import { sessionBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  clearNotices,
  DESKTOP_BUS,
  DESKTOP_PATH,
  readNotices,
} from "../../../../sdk/platform/native/linux/desktop-bus.ts";
import { bindNoticesHost } from "../../../../sdk/platform/notices.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { lazyBus } from "./bus.ts";

const bindNotices: SingleAppBinding = () => {
  const bus = lazyBus(sessionBusAddress);
  const unbind = bindSeam("bindNoticesHost", () =>
    bindNoticesHost({
      read: async () => readNotices(await bus.open()),
      clear: async () => clearNotices(await bus.open()),
      subscribe(changed) {
        let stop = () => {};
        let stopped = false;
        bus.open().then(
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
    bus.close();
  };
};
export default bindNotices;
