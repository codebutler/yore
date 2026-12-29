// The camera, for an app whose code reaches it: allowed by the portal, read
// over PipeWire.
import { bindCameraHost } from "../../../../sdk/platform/camera.ts";
import { createLinuxCameraHost } from "../../../../sdk/platform/native/linux/camera.ts";
import { sessionBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";
import { lazyBus } from "./bus.ts";

const bindCamera: SingleAppBinding = ({ ffiLibrary }) => {
  if (!ffiLibrary) throw new Error("The camera is read by the native library, given to none");
  const bus = lazyBus(sessionBusAddress);
  const unbind = bindSeam("bindCameraHost", () =>
    bindCameraHost(createLinuxCameraHost(ffiLibrary, () => bus.open())),
  );
  return () => {
    unbind();
    bus.close();
  };
};
export default bindCamera;
