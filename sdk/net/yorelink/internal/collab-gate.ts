// YoreLink peer editability. y-session reports connecting / disconnected while
// no verified host is present and describes both as read-only (Text already
// honors that; Slide did not — issue #1038). Hosts are always editable.

import type { LinkParticipant } from "./session-link.ts";

/** The participants as a document's history names them: nobody is noted under a
 *  name they have not proven to be theirs without saying so. */
export function notableParticipants(
  participants: readonly LinkParticipant[],
): { name: string; pubkey?: string }[] {
  return participants.flatMap(({ name, pubkey, unproven }) => {
    if (pubkey) return [{ name, pubkey }];
    return unproven ? [{ name: `${name} (${unproven})` }] : [];
  });
}

/** A peer may author only while the session state is `connected`. */
export function peerSessionEditable(state: string): boolean {
  return state === "connected";
}

/**
 * Banner for a peer that is not authoring. Null once a verified host is
 * present. `hostProblem` says why a host that is there is not taken for the
 * invite's, and is shown instead of a guess.
 */
export function peerReadOnlyBanner(state: string, hostProblem = ""): string | null {
  if (state === "connected") return null;
  if (hostProblem) return hostProblem;
  if (state === "connecting") return "Connecting to host…";
  return "Host disconnected — this session is read only.";
}
