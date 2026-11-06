// Saver-only visual. This machine's hostname bouncing off the screen's edges,
// in its painter worker (logo-worker.ts) on the desktop layer.

import { desktopVisual } from "../../sdk/system/wallpaper/worker.ts";
import { getIdentity } from "../../sdk/system/neighbors/identity.ts";

export function create() {
  return desktopVisual({
    kind: "saver",
    worker: new URL("./logo-worker.ts", import.meta.url),
    onStart(worker) {
      getIdentity()
        .then((id) => worker.post((id as { hostname: string }).hostname))
        .catch(() => {});
    },
  });
}
