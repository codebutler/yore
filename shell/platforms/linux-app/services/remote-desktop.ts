// Remote Desktop for the panel that sets it up.
import { sessionBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { followRemoteDesktop } from "../remote-desktop-service.ts";
import { lazyBus } from "./bus.ts";

const bindRemoteDesktop: SingleAppBinding = () => {
  const bus = lazyBus(sessionBusAddress);
  const release = followRemoteDesktop(() => bus.open());
  return () => {
    release();
    bus.close();
  };
};
export default bindRemoteDesktop;
