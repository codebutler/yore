// The questions asked before the session ends or the computer sleeps: about
// programs that are still open, and about those that stand against it.
import { Box, Text } from "../../../sdk/gui/toolkit.ts";
import { computed, type ReadSignal } from "../../../sdk/std/signal.ts";
import type { ComputerAction } from "../../../sdk/platform/session.ts";
import type { Blocker } from "../../../sdk/platform/native/linux/computer-power.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";
import { bringDialogForward } from "../../../sdk/system/dialog/internal/open-dialog.ts";
import type { EndPurpose } from "./session-end.ts";

const WORDS: Readonly<
  Record<EndPurpose | ComputerAction, { readonly title: string; readonly anyway: string }>
> = {
  logoff: { title: "Log Off", anyway: "Log Off Anyway" },
  restart: { title: "Restart Yore", anyway: "Restart Anyway" },
  shutdown: { title: "Shut Down", anyway: "Shut Down Anyway" },
  reboot: { title: "Restart", anyway: "Restart Anyway" },
  sleep: { title: "Sleep", anyway: "Sleep Anyway" },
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
      .child(new Text("These programs are still open. Some may be asking you to save your work:"))
      .child(new Text().preWrap().bindText(computed(() => sayEach(programs.get()))))
      .child(new Text("What is not saved in them is lost if you go on.")),
    calledOff,
  );

const MOST_LINES = 8;
const LONGEST_LINE = 100;

/** What programs say of themselves, each on a line of its own that is not too
 *  long, and not too many: none can push the buttons off the screen. */
export function sayEach(lines: readonly string[]): string {
  const each = lines.map((line) => {
    const flat = Array.from(line.replace(/\s+/g, " ").trim());
    return flat.length > LONGEST_LINE ? `${flat.slice(0, LONGEST_LINE).join("")}…` : flat.join("");
  });
  const more = each.length - MOST_LINES;
  return more > 0
    ? [...each.slice(0, MOST_LINES), `and ${String(more)} more`].join("\n")
    : each.join("\n");
}

/** Whether to go on in spite of the programs that stand against it, if any,
 *  and of the password the system asks for once all others have closed. */
export const askDespite = (
  purpose: ComputerAction,
  blockers: readonly Blocker[],
  calledOff?: AbortSignal,
): Promise<boolean> => {
  const body = new Box();
  if (blockers.length)
    body
      .child(
        new Text(`${blockers.length > 1 ? "These programs ask" : "A program asks"} you to wait:`),
      )
      .child(
        new Text(sayEach(blockers.map(({ who, why }) => (why ? `${who}: ${why}` : who)))).preWrap(),
      )
      .child(new Text("What is being done there may be damaged if you go on."));
  body.child(
    new Text(
      purpose === "sleep"
        ? "An administrator's password may be asked for."
        : "An administrator's password may be asked for once your programs have closed. " +
            "Without it the computer stays on.",
    ),
  );
  return ask(purpose, body, calledOff);
};
