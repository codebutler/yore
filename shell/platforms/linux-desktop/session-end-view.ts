// The question about programs that are still open when the session is to end.
import { Box, Text } from "../../../sdk/gui/toolkit.ts";
import { computed, type ReadSignal } from "../../../sdk/std/signal.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";
import type { EndPurpose } from "./session-end.ts";

const WORDS: Readonly<Record<EndPurpose, { readonly title: string; readonly anyway: string }>> = {
  logoff: { title: "Log Off", anyway: "Log Off Anyway" },
  restart: { title: "Restart", anyway: "Restart Anyway" },
};
const ANYWAY = "anyway";

/** Resolves true to go on without them. It is a window beside the others, not
 *  over them: the programs may be asking something themselves. */
export async function askToLeave(
  purpose: EndPurpose,
  programs: ReadSignal<readonly string[]>,
  calledOff: AbortSignal,
): Promise<boolean> {
  const { title, anyway } = WORDS[purpose];
  const body = new Box()
    .flexCol()
    .gap(8)
    .w(340)
    .child(new Text("These programs are still open. Some may be asking you to save your work:"))
    .child(new Text().preWrap().bindText(computed(() => programs.get().join("\n"))))
    .child(new Text("What is not saved in them is lost if you go on."));
  const dialog = customDialog({
    title,
    body,
    // Cancel is what Enter and Escape press: this may open as the user types.
    okLabel: "Cancel",
    cancel: false,
    extraButtons: [{ label: anyway, value: ANYWAY }],
    modal: false,
    signal: calledOff,
  });
  return (await dialog.result()) === ANYWAY;
}
