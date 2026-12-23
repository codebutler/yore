// Packages of the system's that an app may need: looked for, and installed.
import {
  connectDBus,
  systemBusAddress,
  type DBusConnection,
} from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { linuxOptionalPackages } from "../../../../sdk/platform/native/linux/optional-packages.ts";
import { bindOptionalPackagesHost } from "../../../../sdk/platform/optional-packages.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";

const bindPackages: SingleAppBinding = () => {
  let bus: Promise<DBusConnection> | null = null;
  const unbind = bindSeam("bindOptionalPackagesHost", () =>
    bindOptionalPackagesHost(
      linuxOptionalPackages({ system: () => (bus ??= connectDBus(systemBusAddress())) }),
    ),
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
export default bindPackages;
