// The computer's language and formats, by systemd-localed.
import { systemBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { systemLocale } from "../../../../sdk/platform/native/linux/locale.ts";
import { bindSystemLocaleHost } from "../../../../sdk/platform/system-locale.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { lazyBus } from "./bus.ts";

const bindSystemLocale: SingleAppBinding = () => {
  const bus = lazyBus(systemBusAddress);
  const unbind = bindSeam("bindSystemLocaleHost", () =>
    bindSystemLocaleHost(systemLocale(() => bus.open(), process.env)),
  );
  return () => {
    unbind();
    bus.close();
  };
};
export default bindSystemLocale;
