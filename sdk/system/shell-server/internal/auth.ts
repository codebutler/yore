import { verifySystem } from "../../identity/internal/system-signature.ts";
import { dbg, PUBKEY_RE } from "./debug.ts";
import {
  DECIDE_TAG,
  HELLO_MAX_AGE_MS,
  HELLO_TAG,
  PROTOCOL_VERSION,
  decideFields,
  helloFields,
  type DecidePayload,
  type HelloPayload,
} from "./protocol.ts";

const SIG_RE = /^[0-9a-f]{128}$/;

/** Verify an announcement before it can identify a serving host. */
export async function verifyHello(
  payload: HelloPayload,
  transportPeerId: string,
  seen: Map<string, number>,
  now = Date.now(),
  warnedSkew?: Set<string>,
  stillConnected: () => boolean = () => true,
): Promise<boolean> {
  const reject = (reason: string) => {
    dbg("hello reject", transportPeerId, reason);
    return false;
  };
  if (!payload || typeof payload !== "object") return reject("malformed");
  if (payload.v !== PROTOCOL_VERSION) return reject("version");
  if (
    typeof payload.hostname !== "string" ||
    !PUBKEY_RE.test(payload.pubkey) ||
    typeof payload.serving !== "boolean" ||
    !Number.isSafeInteger(payload.ts) ||
    typeof payload.sig !== "string" ||
    !SIG_RE.test(payload.sig) ||
    !transportPeerId
  )
    return reject("malformed");
  if (Math.abs(now - payload.ts) > HELLO_MAX_AGE_MS) {
    if (warnedSkew && !warnedSkew.has(transportPeerId)) {
      warnedSkew.add(transportPeerId);
      console.warn("[shell-server] hello clock skew exceeds one minute for peer", transportPeerId);
    }
    return reject("stale");
  }
  if (payload.ts <= (seen.get(transportPeerId) ?? -Infinity)) return reject("replay");
  if (
    !(await verifySystem(
      payload.pubkey,
      HELLO_TAG,
      helloFields(payload, transportPeerId),
      payload.sig,
    ))
  )
    return reject("bad signature or peer id mismatch");
  if (!stillConnected()) return reject("peer left");
  // Concurrent verification may finish out of order.
  if (payload.ts <= (seen.get(transportPeerId) ?? -Infinity)) return reject("replay");
  seen.set(transportPeerId, payload.ts);
  return true;
}

/** Verify a reply against the host chosen for this pending request. */
export async function verifyDecision(
  payload: DecidePayload,
  from: string,
  to: string,
  expectedHostPubkey: string,
  expectedReqId: string,
): Promise<boolean> {
  const reject = (reason: string) => {
    dbg("decide reject", from, reason);
    return false;
  };
  if (!payload || typeof payload !== "object") return reject("malformed");
  if (payload.v !== PROTOCOL_VERSION) return reject("version");
  if (
    payload.reqId !== expectedReqId ||
    typeof payload.ok !== "boolean" ||
    (payload.sid !== undefined && typeof payload.sid !== "string") ||
    (payload.error !== undefined && typeof payload.error !== "string") ||
    (payload.ok && !payload.sid) ||
    !SIG_RE.test(payload.sig) ||
    !from ||
    !to
  )
    return reject("malformed or request mismatch");
  if (
    !(await verifySystem(
      expectedHostPubkey,
      DECIDE_TAG,
      decideFields(payload, from, to),
      payload.sig,
    ))
  )
    return reject("bad signature, host or peer id mismatch");
  return true;
}
