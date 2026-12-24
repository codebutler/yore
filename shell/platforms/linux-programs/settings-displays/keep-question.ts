// "Do you see it?", asked while a change of a display is tried.
import { computed, signal, Text, type Window } from "../../../../sdk/gui/toolkit.ts";
import { customDialog } from "../../../../sdk/system/dialog.ts";
import { TRIAL_MS } from "./monitor-trial.ts";

const KEEP = "keep";

/** Resolves true to keep it. Whoever sees nothing presses Enter or Escape to
 *  find out whether the computer still answers: both go back, for that button
 *  is the default one (a sheet's has the focus) and closing it is no yes.
 *  Keep is a button to go to. */
export async function askToKeep(parent: Window, over: AbortSignal): Promise<boolean> {
  const left = signal(TRIAL_MS / 1000);
  const count = setInterval(() => {
    left.set(Math.max(0, left.get() - 1));
  }, 1000);
  const dialog = customDialog({
    title: "Displays",
    body: new Text()
      .w(300)
      .preWrap()
      .bindText(
        computed(() => {
          const seconds = left.get();
          return `Keep these display settings?\nGoing back in ${String(seconds)} second${seconds === 1 ? "" : "s"}.`;
        }),
      ),
    okLabel: "Go Back",
    cancel: false,
    extraButtons: [{ label: "Keep", value: KEEP }],
    parent,
    signal: over,
  });
  try {
    return (await dialog.result()) === KEEP;
  } finally {
    clearInterval(count);
  }
}
