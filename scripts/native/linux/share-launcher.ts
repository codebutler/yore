// The file server (`/usr/lib/yore/session/share/main.mjs`, build-desktop.ts), run
// by the shared Bun as `yore-share`.
import type { ListeningWorker } from "../../../sdk/platform/native/linux/listening.ts";
import { main } from "../../../shell/platforms/linux-share/daemon.ts";

await main(
  process.argv.slice(2),
  process.env,
  () =>
    new Worker(new URL("../../../sdk/platform/native/linux/listening-worker.ts", import.meta.url), {
      type: "module",
    }) as unknown as ListeningWorker,
);
