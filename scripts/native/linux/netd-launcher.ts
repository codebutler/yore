// YoreNet's process (`/usr/lib/yore/session/netd/main.mjs`, build-desktop.ts),
// run by the shared Bun as `yore-netd`; and `yore-netd draw`, which draws one
// file for a neighbor and has nothing of the rest in it.
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { xdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";

const lib = dirname(process.execPath);
if (process.argv.includes("draw")) {
  const { runDrawer } = await import("../../../shell/platforms/linux-netd/drawer.ts");
  await runDrawer(join(lib, "libyore-skia.so"));
  process.exit(0);
}
const { main } = await import("../../../shell/platforms/linux-netd/daemon.ts");
await main(xdgFolders(process.env, homedir()), lib);
