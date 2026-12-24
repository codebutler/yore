// The "Not Responding: End / Wait" sheet for a Wren watchdog (Wrench W3),
// shared by every app that runs scripts in a worker VM. Pass the result as
// createVM's `watchdog` option.
//
// One sheet per VM: a report while one is up is ignored. When the script
// yields or finishes on its own, the sheet closes itself; a click that races
// that is harmless, because End and Wait only act on a script that is still
// not responding.
import { confirmDialog, type DialogParent } from "../system/dialog.ts";
import type { WrenWatchdogOptions } from "./types.ts";

export function notRespondingSheet(opts: {
  /** The window the script belongs to; null (or an unreachable window) gives
   *  a centered modal instead of a sheet. */
  parent: () => DialogParent;
  /** Dialog title, e.g. the app's name. */
  title: string;
  /** What is not responding, e.g. "The script" or "clock.wren". */
  name: () => string;
  budgetMs?: number;
  /** Called when the user chooses End, before the script is aborted. */
  onEnd?(): void;
}): WrenWatchdogOptions {
  // The sheet on screen, and whether the script answered it for the user.
  let open: { dismiss(): void; dismissed: boolean } | null = null;
  return {
    ...(opts.budgetMs === undefined ? {} : { budgetMs: opts.budgetMs }),
    onNotResponding(control) {
      if (open) return;
      // Aborting withdraws the sheet unanswered (its promise never settles).
      const withdraw = new AbortController();
      const sheet = confirmDialog(
        `${opts.name()} is not responding. End it, or wait for it to finish?`,
        {
          parent: opts.parent(),
          title: opts.title,
          okLabel: "End",
          cancelLabel: "Wait",
          defaultButton: "cancel",
          signal: withdraw.signal,
        },
      );
      const current = {
        dismiss: () => {
          withdraw.abort();
        },
        dismissed: false,
      };
      open = current;
      void sheet.then((end) => {
        if (open === current) open = null;
        if (current.dismissed) return;
        if (end) {
          opts.onEnd?.();
          control.end();
        } else {
          control.wait();
        }
      });
    },
    onResponding() {
      if (!open) return;
      open.dismissed = true;
      open.dismiss();
      open = null;
    },
  };
}
