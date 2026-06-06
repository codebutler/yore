// Host-side registry of per-app "open" handlers — the cross-app launch-argument
// seam. An app registers its handler via pc-os/lifecycle.onOpen; boot's launchApp
// delivers the launch argument (an inert string — a path) to it, both on first
// launch (after mount) and on re-launch of an already-running app (v1's
// openFile → show(path): a running singleton retargets rather than re-spawning).
//
// HOST REALM. The handler is a compartment closure the host holds and calls with
// a plain string; no host object crosses the membrane (the same shape as the
// onCleanup / controllerRef callbacks).
const handlers = new Map<string, (arg: string) => void>();

/** Register (replacing any prior) the open-handler for an app id. */
export function registerOpenHandler(appId: string, handler: (arg: string) => void): void {
  handlers.set(appId, handler);
}

/** Deliver a launch argument to an app's open-handler; returns true if one ran. */
export function deliverOpen(appId: string, arg: string): boolean {
  const h = handlers.get(appId);
  if (!h) return false;
  try {
    h(arg);
  } catch (e) {
    console.error(`[open] "${appId}" open-handler threw`, e);
  }
  return true;
}

/** Drop an app's handler (it is otherwise harmlessly overwritten on re-mount). */
export function clearOpenHandler(appId: string): void {
  handlers.delete(appId);
}
