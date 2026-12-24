// What this computer serves its neighbors, for an app that shows it, and the
// user's own web site for one that shows that.
import { sessionBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { followSharing } from "../sharing-service.ts";
import { lazyBus } from "./bus.ts";

const bindSharing: SingleAppBinding = () => {
  const bus = lazyBus(sessionBusAddress);
  const release = followSharing(() => bus.open());
  return () => {
    release();
    bus.close();
  };
};
export default bindSharing;
