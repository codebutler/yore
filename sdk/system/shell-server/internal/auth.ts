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

function isHelloPayload(value: unknown): value is HelloPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    "v" in value &&
    typeof value.v === "number" &&
    "hostname" in value &&
    typeof value.hostname === "string" &&
    "pubkey" in value &&
    typeof value.pubkey === "string" &&
    "serving" in value &&
    typeof value.serving === "boolean" &&
    "ts" in value &&
    typeof value.ts === "number" &&
    "sig" in value &&
    typeof value.sig === "string"
  );
}

function isDecidePayload(value: unknown): value is DecidePayload {
  return (
    typeof value === "object" &&
    value !== null &&
    "v" in value &&
    typeof value.v === "number" &&
    "reqId" in value &&
    typeof value.reqId === "string" &&
    "ok" in value &&
    typeof value.ok === "boolean" &&
    (!("sid" in value) || value.sid === undefined || typeof value.sid === "string") &&
    (!("error" in value) || value.error === undefined || typeof value.error === "string") &&
    "sig" in value &&
    typeof value.sig === "string"
  );
}

/** Verify an announcement before it can identify a serving host. */
export async function verifyHello(
  payload: unknown,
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
  if (!isHelloPayload(payload)) return reject("malformed");
  if (payload.v !== PROTOCOL_VERSION) return reject("version");
  if (
    !PUBKEY_RE.test(payload.pubkey) ||
    !Number.isSafeInteger(payload.ts) ||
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
  payload: unknown,
  from: string,
  to: string,
  expectedHostPubkey: string,
  expectedReqId: string,
): Promise<boolean> {
  const reject = (reason: string) => {
    dbg("decide reject", from, reason);
    return false;
  };
  if (!isDecidePayload(payload)) return reject("malformed");
  if (payload.v !== PROTOCOL_VERSION) return reject("version");
  if (
    payload.reqId !== expectedReqId ||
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
