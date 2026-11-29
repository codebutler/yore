// The desktop's half of Neighbors sessions, started with the desktop as a
// background service: it binds the sign-in sheet and the desktop's notices
// to the headless Neighbors service (sdk/system/neighbors.ts), and, behind
// the dev flag, registers the demo hosts (neighbors/internal/demo-source.ts).

import { bindNeighborPrompts } from "../../sdk/system/neighbors.ts";
import { registerNeighborSource } from "../../sdk/system/neighbors/internal/sources.ts";
import { neighborsDemoEnabled } from "../../sdk/system/environment/internal/boot-flags.ts";

let unbind: (() => void) | null = null;
let unregisterDemo: (() => void) | null = null;

export async function start(): Promise<void> {
  if (unbind) return;
  unbind = bindNeighborPrompts({
    async signIn(request, parent) {
      const { openNeighborSignIn } = await import("./sign-in-sheet.ts");
      return openNeighborSignIn(request, parent);
    },
    notice(text) {
      void import("../../sdk/system/notify.ts").then(({ notify }) =>
        notify(text, { title: "Neighbors", timeout: 8000 }),
      );
    },
  });
  if (neighborsDemoEnabled()) {
    const { createDemoSource } = await import("../../sdk/system/neighbors/internal/demo-source.ts");
    unregisterDemo = registerNeighborSource(createDemoSource());
  }
}

export function stop(): void {
  unbind?.();
  unbind = null;
  unregisterDemo?.();
  unregisterDemo = null;
}
