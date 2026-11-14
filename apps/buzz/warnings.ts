// Warning system: a cosmetic recreation of a classic warn meter. Each client
// tallies signed `warn` actions it witnesses; warnings decay over 10
// hours. We rate-limit (locally) at one warn per target per hour.

import { recordWarning, warningsFor } from "../../sdk/net/chat/store.ts";
import {
  signAsMe,
  verify,
  traceChatSignatureReject,
} from "../../sdk/net/chat/internal/protocol.ts";
import type { WarnEnvelope, WarnPayload } from "../../sdk/net/chat/internal/protocol.ts";
import { getLobbyActions } from "../../sdk/net/chat/lobby.ts";
import { currentIdentity } from "../../sdk/system/identity.ts";

const HOUR = 3_600_000;
const DECAY_HOURS = 10;
const PER_WARN_PCT = 10;

const recentlyWarned = new Map<string, number>(); // targetPubkey -> lastTs (issued by us)

export async function issueWarn(targetPubkey: string) {
  if (!targetPubkey) return false;
  const last = recentlyWarned.get(targetPubkey) || 0;
  if (Date.now() - last < HOUR) return false;
  const id = currentIdentity();
  if (!id) throw new TypeError("Cannot issue a warning without a current identity");
  if (id.pubkey === targetPubkey) return false;
  const payload = { targetPubkey, signerPubkey: id.pubkey, ts: Date.now() };
  const sig = await signAsMe(payload);
  const actions = getLobbyActions();
  if (!actions || !actions.sendWarn) return false;
  await actions.sendWarn({ ...payload, sig }, undefined);
  // Record locally too — we should see our own warn in our own tally.
  await recordWarning(targetPubkey, id.pubkey, payload.ts);
  recentlyWarned.set(targetPubkey, payload.ts);
  return true;
}

export async function handleIncomingWarn(payload: unknown) {
  if (!payload || typeof payload !== "object") return;
  const { sig, ...rest } = payload as Partial<WarnEnvelope>;
  if (!sig || !rest.targetPubkey || !rest.signerPubkey) return;
  const inner = rest as WarnPayload;
  const ok = await verify(inner, sig, inner.signerPubkey, "warn");
  if (!ok) {
    traceChatSignatureReject("bad-sig", inner.signerPubkey, "warn");
    return;
  }
  // Deduplicate within an hour: see if we've already recorded this
  // (signer,target) within the last hour.
  const existing = await warningsFor(inner.targetPubkey);
  const recent = existing.find(
    (r) => r.signer === inner.signerPubkey && Math.abs(r.ts - inner.ts) < HOUR,
  );
  if (recent) return;
  await recordWarning(inner.targetPubkey, inner.signerPubkey, inner.ts);
}

export async function warnLevel(targetPubkey: string) {
  const records = await warningsFor(targetPubkey);
  const now = Date.now();
  let level = 0;
  for (const r of records) {
    const ageHours = (now - r.ts) / HOUR;
    if (ageHours >= DECAY_HOURS) continue;
    const decayed = PER_WARN_PCT * Math.max(0, 1 - ageHours / DECAY_HOURS);
    level += decayed;
  }
  return Math.min(100, Math.round(level));
}
