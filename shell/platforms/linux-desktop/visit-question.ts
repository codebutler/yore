// The question whether someone at another computer may see this desktop, or use
// it. They choose when it comes, so nothing meant for what lies under it may
// agree: it takes no keys by itself, closing it says no, and the buttons that
// agree wait until it could be read.
import { Text } from "../../../sdk/gui/toolkit.ts";
import type { VisitAnswer } from "../../../sdk/platform/native/linux/visit-wire.ts";
import { customDialog } from "../../../sdk/system/dialog.ts";
import {
  NEVER_AGAIN,
  type NeverAgain,
  neverAgainButton,
} from "../../../sdk/system/dialog/internal/ask-to-allow.ts";

/** A question as the user reads it. */
export interface Shown {
  readonly title: string;
  readonly message: string;
  /** What may be remembered; both when it is not said. */
  readonly lasting?: { readonly always: boolean; readonly block: boolean };
  /** What Always Allow gives beyond this once: its tooltip. */
  readonly always?: string;
  /** For a program that was refused before. */
  readonly neverAgain?: NeverAgain | undefined;
}

const ALWAYS = "Always Allow";
const ONCE = "Allow Once";
const isAnswer = (value: unknown): value is VisitAnswer =>
  value === "always" || value === "once" || value === "block";

export interface AskedVisit {
  /** The user's answer. Never settles once `signal` aborts. */
  readonly answer: Promise<VisitAnswer>;
  /** The question is off the screen: it still shows while it leaves. */
  readonly gone: Promise<void>;
}

export function askAboutVisit(
  { title, message, lasting = { always: true, block: true }, always, neverAgain }: Shown,
  signal: AbortSignal,
): AskedVisit {
  const body = new Text(message).preWrap().maxW(452);
  const gone = new Promise<void>((resolve) => {
    body.own(resolve);
  });
  const dialog = customDialog({
    title,
    body,
    // What Enter and Escape press, once the user went to it.
    okLabel: "Don't Allow",
    cancel: false,
    extraButtons: [
      ...neverAgainButton(neverAgain),
      ...(lasting.block ? [{ label: "Block", value: "block", leading: true }] : []),
      ...(lasting.always
        ? [{ label: ALWAYS, value: "always", ...(always ? { tooltip: always } : {}) }]
        : []),
      { label: ONCE, value: "once" },
    ],
    agree: lasting.always ? [ALWAYS, ONCE] : [ONCE],
    modal: false,
    signal,
  });
  return {
    answer: dialog.result().then((answer) => {
      if (answer === NEVER_AGAIN.value) neverAgain?.choose();
      return isAnswer(answer) ? answer : "deny";
    }),
    gone,
  };
}
