// Machines run in the system's QEMU, on a network NetworkManager makes.
import { bindMachineHost } from "../../../../sdk/platform/machine-host.ts";
import { createMachineHost } from "../../../../sdk/platform/native/linux/qemu/machine.ts";
import { createMachineNetwork } from "../../../../sdk/platform/native/linux/qemu/network.ts";
import { workerHost } from "../../../../sdk/platform/worker-host.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";

const bindMachines: SingleAppBinding = () =>
  bindSeam("bindMachineHost", () =>
    bindMachineHost(
      createMachineHost({
        network: createMachineNetwork(),
        worker: () =>
          workerHost().createModuleWorker(
            new URL("../../../../sdk/platform/native/linux/qemu/wire-worker.ts", import.meta.url),
          ),
        frames: () =>
          workerHost().createModuleWorker(
            new URL("../../../../sdk/platform/native/linux/qemu/frames-worker.ts", import.meta.url),
          ),
      }),
    ),
  );
export default bindMachines;
