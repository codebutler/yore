// The computer's battery, as UPower tells it.
import { bindBatteryHost } from "../../../../sdk/platform/battery.ts";
import {
  connectDBus,
  systemBusAddress,
  type DBusConnection,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { followBattery } from "../../../../sdk/platform/native/linux/power.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";

const bindBattery: SingleAppBinding = () => {
  let bus: Promise<DBusConnection> | null = null;
  const unbind = bindSeam("bindBatteryHost", () =>
    bindBatteryHost({
      follow(changed) {
        let stop = () => {};
        let stopped = false;
        (bus ??= connectDBus(systemBusAddress())).then(
          (made) => {
            if (!stopped) stop = followBattery(made, changed);
          },
          () => {
            if (!stopped) changed(null);
          },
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
export default bindBattery;
