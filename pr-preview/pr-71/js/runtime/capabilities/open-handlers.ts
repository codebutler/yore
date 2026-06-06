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
// The launch arg made readable DURING mount (before onOpen fires post-mount), so
// a document app can branch at construction — open the launched file instead of
// restoring/creating a draft. Set by boot right before App() runs, cleared after
// the post-mount onOpen delivery.
const pendingArgs = new Map<string, string>();

/** Register (replacing any prior) the open-handler for an app id. */
export function registerOpenHandler(appId: string, handler: (arg: string) => void): void {
  handlers.set(appId, handler);
}

/** Boot: stash the launch arg so launchArg() can read it during the mount. */
export function setPendingArg(appId: string, arg: string): void {
  pendingArgs.set(appId, arg);
}
/** The launch arg an app received at mount (pc-os/lifecycle.launchArg), or null. */
export function getPendingArg(appId: string): string | null {
  return pendingArgs.get(appId) ?? null;
}
/** Boot: clear the pending arg once the post-mount onOpen delivery has run. */
export function clearPendingArg(appId: string): void {
  pendingArgs.delete(appId);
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
