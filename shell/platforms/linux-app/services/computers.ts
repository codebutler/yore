// The computers `yore-netd` finds on YoreNet, for the program that lists them.
import { bindComputersHost, type ComputersState } from "../../../../sdk/platform/computers.ts";
import { sessionBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { serviceOnBus } from "../../../../sdk/platform/native/linux/service-bus.ts";
import { yoreNetServiceHost } from "../../../../sdk/platform/yorenet-service.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";
import { COMPUTERS_SERVICE, LOOK_EVERY_MS } from "../computers-state.ts";
import { lazyBus } from "./bus.ts";

const bindComputers: SingleAppBinding = () => {
  const bus = lazyBus(sessionBusAddress);
  const service = serviceOnBus<ComputersState>(() => bus.open(), COMPUTERS_SERVICE);
  const unbind = bindSeam("bindComputersHost", () =>
    bindComputersHost({
      read: () => service.read(),
      subscribe: (listener) => service.subscribe(listener),
      look() {
        const look = () => {
          service.ask("look").catch((error: unknown) => {
            console.warn("[computers] nobody looks for screens:", String(error));
          });
        };
        look();
        const timer = setInterval(look, LOOK_EVERY_MS);
        return () => {
          clearInterval(timer);
        };
      },
      async connect() {
        await yoreNetServiceHost()?.connect();
      },
    }),
  );
  return () => {
    unbind();
    service.dispose();
    bus.close();
  };
};
export default bindComputers;
