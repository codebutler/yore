// Machines run in the system's QEMU, on a network NetworkManager makes; the
// small Macs, which run in Yore, find the shared folders there (AppleShare).
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { bindMachineHost } from "../../../../sdk/platform/machine-host.ts";
import { createMachineHost } from "../../../../sdk/platform/native/linux/qemu/machine.ts";
import { createMachineNetwork } from "../../../../sdk/platform/native/linux/qemu/network.ts";
import { StillSaving } from "../../../../sdk/platform/native/linux/still-saving.ts";
import { createXdgTrash } from "../../../../sdk/platform/native/linux/trash.ts";
import { xdgFolders } from "../../../../sdk/platform/native/linux/xdg.ts";
import { bunRenameNew } from "../../../../sdk/platform/native/real-file-rename.ts";
import { workerHost } from "../../../../sdk/platform/worker-host.ts";
import { appWindows, getProc } from "../../../../sdk/system/apps.ts";
import { progressDialog } from "../../../../sdk/system/dialog.ts";
import { notify } from "../../../../sdk/system/notify.ts";
import { isSessionEnding } from "../../../../sdk/system/windows/state.ts";
import { descriptionFile } from "../../linux-share/description.ts";
import { withOldMacs } from "../../linux-share/old-macs.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";

const bindMachines: SingleAppBinding = ({ app }) => {
  const host = createMachineHost({
    network: createMachineNetwork(),
    worker: () =>
      workerHost().createModuleWorker(
        new URL("../../../../sdk/platform/native/linux/qemu/wire-worker.ts", import.meta.url),
      ),
    frames: () =>
      workerHost().createModuleWorker(
        new URL("../../../../sdk/platform/native/linux/qemu/frames-worker.ts", import.meta.url),
      ),
  });
  const { runtime, data } = xdgFolders(process.env, homedir());
  const label = app.manifest.label ?? "Machines";
  const saves = runtime === null ? null : new StillSaving(runtime, { label, isApp: true });
  // Outside a session nothing is shared.
  const macs =
    runtime === null
      ? null
      : withOldMacs(host, {
          file: descriptionFile(runtime),
          renameNew: bunRenameNew(),
          trash: createXdgTrash({ home: join(data, "Trash"), uid: userInfo().uid }),
          notify: (text, title = "AppleShare") => notify(text, { title, timeout: 8000 }),
          app: {
            stay: () => getProc(app.id).keepAlive(),
            hasWindow: () => appWindows(app.id).length > 0,
            tell(file) {
              saves?.set("macs", file);
            },
            isSessionEnding,
            show: (message, giveUp) =>
              progressDialog(
                {
                  title: label,
                  message,
                  oneLine: true,
                  opensInactive: true,
                  cancelLabel: "Quit Without Saving",
                  onlyButton: true,
                },
                giveUp,
              ),
          },
        });
  const bound = {
    ...(macs?.host ?? host),
    ...(saves && {
      // (A name is no path.)
      whileSaving: (name: string, save: () => Promise<void>) =>
        saves.during(name.replaceAll("/", "-"), save),
    }),
  };
  const unbind = bindSeam("bindMachineHost", () => bindMachineHost(bound));
  return async () => {
    unbind();
    // The app ends after this: first what the Macs wrote is stored.
    await macs?.end();
  };
};
export default bindMachines;
