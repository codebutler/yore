// The update service (`/usr/lib/yore/session/updates/main.mjs`,
// build-desktop.ts), run by the shared Bun as `yore-updates`, as root.
import { main } from "../../../shell/platforms/linux-updates/daemon.ts";

await main(process.env);
