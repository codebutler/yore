// The synced folders, for an app that shows them or marks their files.
import { sessionBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { followSync } from "../sync-service.ts";
import { lazyBus } from "./bus.ts";

const bindSync: SingleAppBinding = () => {
  const bus = lazyBus(sessionBusAddress);
  const release = followSync(() => bus.open());
  return () => {
    release();
    bus.close();
  };
};
export default bindSync;
