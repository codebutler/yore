// The questions asked before the session ends or the computer sleeps: about
// programs that are still open, and about those that stand against it.
import { Box, Text } from "../../../sdk/gui/toolkit.ts";
import { computed, type ReadSignal } from "../../../sdk/std/signal.ts";
import type { ComputerAction } from "../../../sdk/platform/session.ts";
import type { Blocker } from "../../../sdk/platform/native/linux/computer-power.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";
import { bringDialogForward } from "../../../sdk/system/dialog/internal/open-dialog.ts";
import { sayEach } from "./say-each.ts";
import type { EndPurpose } from "./session-end.ts";

const WORDS: Readonly<
  Record<
    EndPurpose | ComputerAction,
    { readonly title: string; readonly verb: string; readonly anyway: string }
  >
> = {
  logoff: { title: "Log Off", verb: "Log off", anyway: "Log Off Anyway" },
  restart: { title: "Restart Yore", verb: "Restart Yore", anyway: "Restart Anyway" },
  shutdown: { title: "Shut Down", verb: "Shut down", anyway: "Shut Down Anyway" },
  reboot: { title: "Restart", verb: "Restart", anyway: "Restart Anyway" },
  sleep: { title: "Sleep", verb: "Go to sleep", anyway: "Sleep Anyway" },
};
const ANYWAY = "anyway";

/** Resolves true to go on. It is a window beside the others, not over them:
 *  the programs may be asking something themselves. */
async function ask(
  purpose: EndPurpose | ComputerAction,
  body: Box,
  calledOff?: AbortSignal,
): Promise<boolean> {
  const { title, anyway } = WORDS[purpose];
  const dialog = customDialog({
    title,
    body: body.flexCol().gap(8).w(340),
    // Cancel is what Enter and Escape press: this may open as the user types.
    okLabel: "Cancel",
    cancel: false,
    extraButtons: [{ label: anyway, value: ANYWAY }],
    modal: false,
    ...(calledOff ? { signal: calledOff } : {}),
  });
  bringDialogForward(dialog);
  return (await dialog.result()) === ANYWAY;
}

/** Whether to go on without the programs that are still open. */
export const askToLeave = (
  purpose: EndPurpose,
  programs: ReadSignal<readonly string[]>,
  calledOff: AbortSignal,
): Promise<boolean> =>
  ask(
    purpose,
    new Box()
      .child(new Text(`${WORDS[purpose].verb} without saving?`))
      .child(new Text("These programs are still open:"))
      .child(new Text().preWrap().bindText(computed(() => sayEach(programs.get())))),
    calledOff,
  );

/** Whether to go on in spite of the programs that stand against it, if any,
 *  and of the password the system asks for once all others have closed. */
export const askDespite = (
  purpose: ComputerAction,
  blockers: readonly Blocker[],
  calledOff?: AbortSignal,
): Promise<boolean> => {
  const body = new Box().child(new Text(`${WORDS[purpose].verb} now?`));
  if (blockers.length)
    body
      .child(
        new Text(
          purpose === "sleep"
            ? "These programs are still busy:"
            : "These programs are still busy. Stopping them may cause damage:",
        ),
      )
      .child(
        new Text(sayEach(blockers.map(({ who, why }) => (why ? `${who}: ${why}` : who)))).preWrap(),
      );
  // The programs are gone when it is asked for, and without it the computer stays on.
  body.child(
    new Text(
      purpose === "sleep"
        ? "You may need an administrator's password."
        : "Your programs close first. Then you may need an administrator's password.",
    ),
  );
  return ask(purpose, body, calledOff);
};
