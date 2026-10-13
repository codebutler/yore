// Who a file session is recorded as: the signed-in identity, if there is one.
// Every host's VFS gets its participants here.

import { currentIdentity } from "../../identity.ts";
import type { SessionParticipant } from "./file-records.ts";

export function identityParticipants(): SessionParticipant[] {
  const me = currentIdentity();
  return me ? [{ name: me.screenName || "You", pubkey: me.pubkey }] : [];
}
