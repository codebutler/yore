// The computer's people, by its own tools and logind.
import { dirname } from "node:path";
import { systemBusAddress } from "../../../../sdk/platform/native/linux/dbus/connection.ts";
import { computerUsers } from "../../../../sdk/platform/native/linux/users.ts";
import { bindComputerUsersHost } from "../../../../sdk/platform/computer-users.ts";
import { bindSeam } from "../../seams.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { lazyBus } from "./bus.ts";

const bindComputerUsers: SingleAppBinding = () => {
  const bus = lazyBus(systemBusAddress);
  const unbind = bindSeam("bindComputerUsersHost", () =>
    bindComputerUsersHost(
      computerUsers({ open: () => bus.open(), programs: dirname(process.execPath) }),
    ),
  );
  return () => {
    unbind();
    bus.close();
  };
};
export default bindComputerUsers;
