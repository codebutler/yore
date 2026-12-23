// "Do you see it?", asked while a change of a display is tried.
import { Text, type Window } from "../../../../sdk/gui/toolkit.ts";
import { customDialog } from "../../../../sdk/system/dialog.ts";
import { TRIAL_MS } from "./monitor-trial.ts";

const KEEP = "keep";

/** Resolves true to keep it. Whoever sees nothing presses Enter or Escape to
 *  find out whether the computer still answers: both go back, for that button
 *  is the default one (a sheet's has the focus) and closing it is no yes.
 *  Keep is a button to go to. */
export async function askToKeep(parent: Window, over: AbortSignal): Promise<boolean> {
  const dialog = customDialog({
    title: "Displays",
    body: new Text(
      `Keep this setting? It goes back by itself in ${String(TRIAL_MS / 1000)} seconds.`,
    ).w(300),
    okLabel: "Go Back",
    cancel: false,
    extraButtons: [{ label: "Keep", value: KEEP }],
    parent,
    signal: over,
  });
  return (await dialog.result()) === KEEP;
}
