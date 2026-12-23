// An app opened by a `<scheme>:join?…` link. A link can come from anybody's
// page, message or document, and joining goes online under the user's name, so
// following one asks first.

import { confirmDialog } from "../../system/dialog.ts";
import { parseJoinParams, roomIdForSecret } from "./invite.ts";

/** The live session an invite opens, for a peer's window. */
export interface AcceptedInvite {
  readonly roomId: string;
  readonly secret: string;
  readonly hostPubkey: string;
}

/** Asks whether to join the live document somebody shares by a link.
 *  `label`: the app's name, as in "Page". */
export function confirmJoin(label: string): Promise<boolean> {
  return confirmDialog(
    `Join a live ${label} document?\n\nYou go online, and everybody in it sees your name. Only join when you know who sent the link.`,
    { title: "Join This Document?", okLabel: "Join", defaultButton: "cancel" },
  );
}

/** What the link asks for: null when it is no invite, "declined" when the user
 *  would not join, else the session to join. */
export async function acceptInvite(
  url: URL,
  label: string,
): Promise<AcceptedInvite | "declined" | null> {
  const params = parseJoinParams(url);
  if (!params) return null;
  if (!(await confirmJoin(label))) return "declined";
  return { roomId: await roomIdForSecret(params.secret), ...params };
}
