// The computer's battery, as UPower tells it.
import { bindBatteryHost } from "../../../../sdk/platform/battery.ts";
import { systemBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { followBattery } from "../../../../sdk/platform/native/linux/power.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { lazyBus } from "./bus.ts";

const bindBattery: SingleAppBinding = () => {
  const bus = lazyBus(systemBusAddress);
  const unbind = bindSeam("bindBatteryHost", () =>
    bindBatteryHost({
      follow(changed) {
        let stop = () => {};
        let stopped = false;
        bus.open().then(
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
    bus.close();
  };
};
export default bindBattery;
