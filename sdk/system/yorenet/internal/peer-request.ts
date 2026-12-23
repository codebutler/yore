// The one way a YoreNet service asks the person at this computer whether a
// verified requester may do something: the service's peer policy answers
// first (trusted or blocked), and otherwise a floating dialog asks — Allow
// Once, Always Allow, Deny, Block. Floating, not a screen modal: the request
// arrived unasked, so the person keeps working while they decide, and the
// dialog takes no keys (an Enter they were already typing cannot approve it).

import { messageDialog } from "../../dialog.ts";
import { shownName } from "../../../std/shown-name.ts";
import { notify } from "../../notify.ts";
import type { PeerPolicy } from "./peer-policy.ts";

export interface PeerRequest {
  /** The requester's VERIFIED identity pubkey. */
  readonly pubkey: string;
  /** The name they asked under. */
  readonly name: string;
  /** What they ask for, in the service's grant names ("view", "shell"…). */
  readonly grant: string;
  /** The dialog's title. */
  readonly title: string;
  /** What they want, completing "<name> (<key>…) wants to …". */
  readonly wants: string;
  /** What Always Allow trusts them with (default: just `grant`). */
  readonly trustGrants?: readonly string[];
  /** The Deny button's label (default "Deny"). */
  readonly denyLabel?: string;
  /** Withdraws the question (the request was cancelled). */
  readonly signal?: AbortSignal;
}

/** allow: go ahead; deny: refuse this time; block: refused, and they now are
 *  blocked; null: the question was withdrawn. */
export type PeerAnswer = "allow" | "deny" | "block" | null;

const ALLOW_ONCE = "Allow Once";
const ALWAYS_ALLOW = "Always Allow";
const BLOCK = "Block";

export async function askPeer(policy: PeerPolicy, request: PeerRequest): Promise<PeerAnswer> {
  const name = shownName(request.name);
  const who = `${name || "Someone"} (${request.pubkey.slice(0, 12)}…)`;
  const decision = policy.decide(request.pubkey, request.grant);
  if (decision === "blocked") return "block";
  if (decision === "trusted") {
    // Nothing was asked, so say what happened.
    notify(`${who} is trusted to ${request.wants}.`, { title: request.title });
    return "allow";
  }
  const deny = request.denyLabel ?? "Deny";
  const answer = await messageDialog(
    `${who} wants to ${request.wants}.\n\nAlways Allow and Block are remembered; change them in Settings ▸ YoreNet.`,
    {
      title: request.title,
      // The first is the primary, at the right; the rest go left to right before
      // it, so the refusals sit away from it: Block, Deny, Always Allow, Allow Once.
      buttons: [ALLOW_ONCE, BLOCK, deny, ALWAYS_ALLOW],
      agree: [ALLOW_ONCE, ALWAYS_ALLOW],
      modal: false,
      ...(request.signal ? { signal: request.signal } : {}),
    },
  );
  if (request.signal?.aborted) return null;
  if (answer === ALWAYS_ALLOW) {
    for (const grant of request.trustGrants ?? [request.grant])
      policy.trust(request.pubkey, name, grant);
    return "allow";
  }
  if (answer === ALLOW_ONCE) return "allow";
  if (answer === BLOCK) {
    policy.block(request.pubkey, name);
    return "block";
  }
  return "deny";
}
