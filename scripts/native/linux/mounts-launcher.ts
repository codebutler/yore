// The file servers' process (`/usr/lib/yore/session/mounts/main.mjs`,
// build-desktop.ts), run by the shared Bun as `yore-mounts`.
import { homedir } from "node:os";
import { dirname } from "node:path";
import { xdgFolders } from "../../../sdk/platform/native/linux/xdg.ts";
import { main } from "../../../shell/platforms/linux-mounts/daemon.ts";

await main(xdgFolders(process.env, homedir()), dirname(process.execPath));
