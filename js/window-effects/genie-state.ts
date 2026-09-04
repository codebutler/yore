// The genie effect's native capture payload is effect-owned state, not a
// property on the renderer's window element. WindowHandle interning gives the
// effect one stable, collectable key for each live window.

import type { captureWindow } from "../html-canvas.ts";
import type { WindowHandle } from "../../sdk/platform/window.ts";

type GenieSnapshot = NonNullable<Awaited<ReturnType<typeof captureWindow>>>;

const snapshots = new WeakMap<WindowHandle, GenieSnapshot>();

export function setGenieSnapshot(handle: WindowHandle, snapshot: GenieSnapshot): void {
  snapshots.set(handle, snapshot);
}

export function genieSnapshot(handle: WindowHandle): GenieSnapshot | undefined {
  return snapshots.get(handle);
}

export function clearGenieSnapshot(handle: WindowHandle): void {
  snapshots.delete(handle);
}
