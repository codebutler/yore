// The question whether someone at another computer may see this desktop, or use
// it. They choose when it comes, so nothing meant for what lies under it may
// agree: it takes no keys by itself, closing it says no, and the buttons that
// agree wait until it could be read.
import { Text } from "../../../sdk/gui/toolkit.ts";
import type { VisitAnswer } from "../../../sdk/platform/native/linux/visit-wire.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";

/** A question as the user reads it. */
export interface Shown {
  readonly title: string;
  readonly message: string;
}

const ALWAYS = "Always Allow";
const ONCE = "Allow Once";
const isAnswer = (value: unknown): value is VisitAnswer =>
  value === "always" || value === "once" || value === "block";

/** The user's answer. Never settles once `signal` aborts. */
export async function askAboutVisit(
  { title, message }: Shown,
  signal: AbortSignal,
): Promise<VisitAnswer> {
  const answer = await customDialog({
    title,
    body: new Text(message).preWrap().maxW(452),
    // What Enter and Escape press, once the user went to it.
    okLabel: "Deny",
    cancel: false,
    extraButtons: [
      { label: "Block", value: "block", leading: true },
      { label: ALWAYS, value: "always" },
      { label: ONCE, value: "once" },
    ],
    agree: [ALWAYS, ONCE],
    modal: false,
    signal,
  }).result();
  return isAnswer(answer) ? answer : "deny";
}
