// A yes or no that a program asks for by itself, so while the user may be
// typing or about to press something else. It floats and takes no keys, what
// agrees waits until it could be read (in-front.ts), and once the user went to
// it Enter and Escape refuse. For a question with more than one way to agree,
// give `customDialog` the same options.
import { Box, Text } from "../../../gui/toolkit.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { customDialog } from "./open-dialog.ts";

/** The way out for a user who was asked before, and said no. */
export interface NeverAgain {
  /** What it does, and for how long. */
  readonly note: string;
  /** The user chose it; the question itself is answered with a no. */
  choose(): void;
}
/** The button for it. */
export const NEVER_AGAIN = { label: "Don't Ask Again", value: "never", leading: true } as const;

/** What is asked, and what the two buttons say. */
export interface AskedToAllow {
  readonly title: string;
  readonly body: string | WidgetNode;
  readonly agree: string;
  readonly refuse: string;
  /** Takes the question away; it is then never answered. */
  readonly signal?: AbortSignal;
  readonly neverAgain?: NeverAgain | undefined;
}

const AGREED = "agreed";
const ASKED_WIDTH = 420;

/** Asks it: true only when the user pressed what agrees. */
export async function askToAllow(asked: AskedToAllow): Promise<boolean> {
  const { title, body, agree, refuse, signal, neverAgain } = asked;
  const said =
    typeof body === "string" ? new Text(body).preWrap().wrapAnywhere().maxW(ASKED_WIDTH) : body;
  const answer = await customDialog({
    title,
    body: neverAgain
      ? new Box()
          .flexCol()
          .gap(10)
          .children([said, new Text(neverAgain.note).preWrap().maxW(ASKED_WIDTH)])
      : said,
    okLabel: refuse,
    cancel: false,
    extraButtons: [...(neverAgain ? [NEVER_AGAIN] : []), { label: agree, value: AGREED }],
    agree: [agree],
    modal: false,
    ...(signal ? { signal } : {}),
  }).result();
  if (answer === NEVER_AGAIN.value) neverAgain?.choose();
  return answer === AGREED;
}
