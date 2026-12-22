// YoreNet's process (`/usr/lib/yore/session/netd/main.mjs`, build-desktop.ts),
// run by the shared Bun as `yore-netd`.
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { xdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import { main } from "../../../shell/platforms/linux-netd/daemon.ts";

await main(xdgFolders(process.env, homedir()), resolve(dirname(Bun.main), "../.."));
