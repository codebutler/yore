// A yes or no that a program asks for by itself, so while the user may be
// typing or about to press something else. It floats and takes no keys, what
// agrees waits until it could be read (in-front.ts), and once the user went to
// it Enter and Escape refuse. For a question with more than one way to agree,
// give `customDialog` the same options.
import { Text } from "../../../gui/toolkit.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";
import { customDialog } from "./open-dialog.ts";

/** What is asked, and what the two buttons say. */
export interface AskedToAllow {
  readonly title: string;
  readonly body: string | WidgetNode;
  readonly agree: string;
  readonly refuse: string;
  /** Takes the question away; it is then never answered. */
  readonly signal?: AbortSignal;
}

const AGREED = "agreed";

/** Asks it: true only when the user pressed what agrees. */
export async function askToAllow(asked: AskedToAllow): Promise<boolean> {
  const { title, body, agree, refuse, signal } = asked;
  const answer = await customDialog({
    title,
    body: typeof body === "string" ? new Text(body).preWrap().wrapAnywhere().maxW(420) : body,
    okLabel: refuse,
    cancel: false,
    extraButtons: [{ label: agree, value: AGREED }],
    agree: [agree],
    modal: false,
    ...(signal ? { signal } : {}),
  }).result();
  return answer === AGREED;
}
