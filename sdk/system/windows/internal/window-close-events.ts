import type { Window } from "../../../gui/toolkit.ts";

export const TOPIC_WINDOW_CLOSED = "yore.window.closed";

/** The completed semantic close result. Retained windows may be shown again;
 * detached windows have released their mounted lifetime. */
export interface WindowClosedSettlement {
  readonly window: Window;
  readonly disposition: "retained" | "detached";
}
