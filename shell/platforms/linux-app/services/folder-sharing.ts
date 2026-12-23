// The shared folders for other computers: the file server systemd starts.
import { homedir, userInfo } from "node:os";
import { bindFolderSharingHost } from "../../../../sdk/platform/folder-sharing.ts";
import { systemBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { linuxFolderSharing } from "../../../../sdk/platform/native/linux/folder-sharing.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";
import { linuxYoreFolders } from "../folders.ts";
import { lazyBus } from "./bus.ts";

const bindFolderSharing: SingleAppBinding = () => {
  const folders = xdgFolders(process.env, homedir());
  // Outside a session there is nobody to share for.
  if (!folders.runtime) return () => {};
  const { runtime } = folders;
  const bus = lazyBus(systemBusAddress);
  const unbind = bindSeam("bindFolderSharingHost", () =>
    bindFolderSharingHost(
      linuxFolderSharing({
        settings: linuxYoreFolders(folders).settings,
        uid: userInfo().uid,
        runtime,
        bus: () => bus.open(),
      }),
    ),
  );
  return () => {
    unbind();
    bus.close();
  };
};
export default bindFolderSharing;
