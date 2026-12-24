// The computer's clock and time zone, by systemd-timedated.
import { systemBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { systemClock } from "../../../../sdk/platform/native/linux/time-date.ts";
import { bindSystemClockHost } from "../../../../sdk/platform/system-clock.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { lazyBus } from "./bus.ts";

const bindSystemClock: SingleAppBinding = () => {
  const bus = lazyBus(systemBusAddress);
  const unbind = bindSeam("bindSystemClockHost", () =>
    bindSystemClockHost(systemClock(() => bus.open())),
  );
  return () => {
    unbind();
    bus.close();
  };
};
export default bindSystemClock;
