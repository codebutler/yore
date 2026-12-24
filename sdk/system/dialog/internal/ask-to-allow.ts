// A yes or no that a program asks for by itself, so while the user may be
// typing or about to press something else. It floats and takes no keys, what
// agrees waits until it could be read (in-front.ts), and once the user went to
// it Enter and Escape refuse. For a question with more than one way to agree,
// give `permissionDialog` the same options.
import { Text } from "../../../gui/toolkit.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { type DialogExtraButton, permissionDialog } from "./open-dialog.ts";

/** The way out for a user who was asked before, and said no. */
export interface NeverAgain {
  /** What it does, and for how long: its button's tooltip. */
  readonly note: string;
  /** The user chose it; the question itself is answered with a no. */
  choose(): void;
}
/** The button for it. */
export const NEVER_AGAIN = { label: "Don't Ask Again", value: "never", leading: true } as const;
/** It among a dialog's buttons, where there is such a way out. */
export const neverAgainButton = (way: NeverAgain | undefined): DialogExtraButton[] =>
  way ? [{ ...NEVER_AGAIN, tooltip: way.note }] : [];

/** What is asked, and what the two buttons say. */
export interface AskedToAllow {
  readonly title: string;
  readonly body: string | WidgetNode;
  readonly agree: string;
  readonly refuse: string;
  /** Takes the question away; it is then never answered. */
  readonly signal?: AbortSignal;
  /** Someone who does not sit here takes it away, which is no answer: `signal`
   *  is to be aborted then. Without this it is a no. */
  readonly takenAway?: () => void;
  readonly neverAgain?: NeverAgain | undefined;
}

const AGREED = "agreed";
const ASKED_WIDTH = 420;

/** Asks it: true only when the user pressed what agrees. */
export async function askToAllow(asked: AskedToAllow): Promise<boolean> {
  const { title, body, agree, refuse, signal, takenAway, neverAgain } = asked;
  const said =
    typeof body === "string" ? new Text(body).preWrap().wrapAnywhere().maxW(ASKED_WIDTH) : body;
  const answer = await permissionDialog({
    title,
    body: said,
    okLabel: refuse,
    cancel: false,
    extraButtons: [...neverAgainButton(neverAgain), { label: agree, value: AGREED }],
    agree: [agree],
    modal: false,
    takenAway,
    ...(signal ? { signal } : {}),
  }).result();
  if (answer === NEVER_AGAIN.value) neverAgain?.choose();
  return answer === AGREED;
}
