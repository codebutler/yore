// pc-os/lifecycle — the CALLING app's own lifecycle. Bound PER-APP in
// buildModuleMap(appId) (like pc-os/storage), so `quit()` acts ONLY on the
// windows this app owns — an app can never quit or close another app's window.
//
// SES boundary: nothing host crosses. quit() takes no args and returns void;
// onBeforeQuit/onPageHide take an inert host-ref-free callback. The window
// teardown runs entirely host-side via the WM.
import { listWindows, closeWindow, activate, restoreWindow } from "/js/runtime/chrome-host/window-manager/index.ts";
import { registerOpenHandler, getPendingArg } from "/js/runtime/capabilities/open-handlers.ts";
import { launch } from "/js/runtime/capabilities/apps.ts";

/** The calling app's lifecycle facade (one instance per app, appId pre-bound). */
export interface Lifecycle {
  /** Gracefully close every window this app owns (v1 host.requestQuit). Each
   *  window runs its own onBeforeClose → close-fade → onClose teardown. A
   *  single-window app quits; a multi-window app closes all its windows. */
  quit(): void;
  /** Bring this app's own window(s) forward (v1 mod.show()): restore the lead if
   *  minimized, otherwise raise + focus it. A no-op when the app has no open
   *  window. Used by a background-running app (e.g. a tray-icon click) to
   *  re-present itself; it can never touch another app's windows. */
  show(): void;
  /** Register the handler that receives a launch argument — the cross-app
   *  launch-argument seam (v1's openFile(entry)/show(path)). launchApp(id, arg)
   *  calls it with the inert string arg, both on first launch (after mount) and
   *  on re-launch of this already-running app (a singleton retargets). A plain
   *  launch (no arg) does not call it. Last registration wins. */
  onOpen(handler: (arg: string) => void): void;
  /** The launch argument this window received at mount (a path), readable DURING
   *  mount — null for a plain launch. A document app checks this to open the
   *  launched file instead of restoring/creating a draft; onOpen then loads it. */
  launchArg(): string | null;
  /** Open a NEW window of THIS app — same as launching it again while running
   *  (v1's "New" / a fresh launch). For a multi-window app this spawns a separate
   *  window; `arg` (a path) reaches the new window's onOpen/launchArg. Narrow by
   *  construction: the appId is pre-bound, so an app can only launch ITSELF. */
  launchNew(arg?: string): void;
  /** Register a pre-quit handler. Deferred to the full lifecycle phase (no-op). */
  onBeforeQuit(handler: () => void): void;
  /** Register a page-hide handler. Deferred to the full lifecycle phase (no-op). */
  onPageHide(handler: () => void): void;
}

export function createLifecycle(appId: string): Lifecycle {
  return {
    quit: (): void => {
      // Snapshot first — closeWindow defers its unregister past the fade, so the
      // registry is not mutated mid-iteration, but the filtered copy is robust
      // regardless.
      for (const e of listWindows().filter((w) => w.appId === appId)) {
        closeWindow(e.instanceKey);
      }
    },
    show: (): void => {
      const mine = listWindows().filter((w) => w.appId === appId);
      if (mine.length === 0) return;
      // Raise the lead (the taskbar-representative window, else the first one);
      // restoreWindow / activate both bring it to front + focus.
      const lead = mine.find((w) => w.taskbarEligible) ?? mine[0];
      if (lead.minimized) restoreWindow(lead.instanceKey);
      else activate(lead.instanceKey);
    },
    onOpen: (handler: (arg: string) => void): void => { registerOpenHandler(appId, handler); },
    launchArg: (): string | null => getPendingArg(appId),
    // Launch a new window of THIS app (launch is host-side; appId is fixed here,
    // so this can only ever open another window of the calling app — never another
    // app). launchApp's singleton guard is irrelevant for multi-window doc apps.
    launchNew: (arg?: string): void => { launch(appId, arg); },
    onBeforeQuit: (_handler: () => void): void => {},
    onPageHide: (_handler: () => void): void => {},
  };
}
