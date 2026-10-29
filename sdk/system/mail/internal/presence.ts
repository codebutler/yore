import { mailNetDebug } from "./net-debug.ts";
import {
  signSystem,
  systemTranscript,
  verifySystem,
} from "../../identity/internal/system-signature.ts";

const MAX_AGE_MS = 60_000;
const PUBKEY = /^[0-9a-f]{64}$/;
const SIGNATURE = /^[0-9a-f]{128}$/;
const MAX_SCREEN_NAME_LENGTH = 128;

interface HelloFields {
  v: 2;
  pubkey: string;
  peerId: string;
  roomId: string;
  issuedAt: number;
  screenName: string;
}

export interface SignedHello extends HelloFields {
  sig: string;
}

export function helloTranscript(fields: HelloFields): Uint8Array {
  return systemTranscript("yore-mail-presence-v2", [
    fields.v,
    fields.pubkey,
    fields.peerId,
    fields.roomId,
    fields.issuedAt,
    fields.screenName,
  ]);
}

export async function signHello(
  identity: { signingPubkey: string; screenName: string | null },
  peerId: string,
  roomId: string,
  issuedAt = Date.now(),
  signer?: (transcript: Uint8Array) => Promise<string>,
): Promise<SignedHello> {
  const fields: HelloFields = {
    v: 2,
    pubkey: identity.signingPubkey,
    peerId,
    roomId,
    issuedAt,
    screenName: (identity.screenName || "").trim().slice(0, MAX_SCREEN_NAME_LENGTH),
  };
  return {
    ...fields,
    sig: signer
      ? await signer(helloTranscript(fields))
      : await signSystem(fields.pubkey, "yore-mail-presence-v2", [
          fields.v,
          fields.pubkey,
          fields.peerId,
          fields.roomId,
          fields.issuedAt,
          fields.screenName,
        ]),
  };
}

/** Verify the identity and transport binding before granting a roster entry.
 * `seen` is scoped to one joined room and rejects duplicate or older hellos. */
export async function acceptHello(
  payload: unknown,
  senderPeerId: string,
  roomId: string,
  seen: Map<string, number>,
  now = Date.now(),
  warnedClockSkew?: Set<string>,
  warnedOldBuild?: Set<string>,
): Promise<SignedHello | null> {
  const reject = (reason: string): null => {
    mailNetDebug("rejected presence", { reason, peerId: senderPeerId });
    return null;
  };
  if (!payload || typeof payload !== "object") return reject("malformed");
  const p = payload as Partial<SignedHello>;
  if ((payload as { v?: unknown }).v === 1) {
    if (warnedOldBuild && !warnedOldBuild.has(senderPeerId)) {
      warnedOldBuild.add(senderPeerId);
      console.info(
        "[mail-net] peer runs an older Yore; letters to it wait until it reloads",
        senderPeerId,
      );
    }
    return reject("old build (v1 hello)");
  }
  if (
    p.v !== 2 ||
    typeof p.pubkey !== "string" ||
    !PUBKEY.test(p.pubkey) ||
    typeof p.peerId !== "string" ||
    typeof p.roomId !== "string" ||
    typeof p.issuedAt !== "number" ||
    !Number.isSafeInteger(p.issuedAt) ||
    typeof p.screenName !== "string" ||
    p.screenName.length > MAX_SCREEN_NAME_LENGTH ||
    typeof p.sig !== "string" ||
    !SIGNATURE.test(p.sig)
  )
    return reject("malformed or unsigned");
  if (p.peerId !== senderPeerId) return reject("peer id mismatch");
  if (p.roomId !== roomId) return reject("room mismatch");
  if (Math.abs(now - p.issuedAt) > MAX_AGE_MS) {
    if (warnedClockSkew && !warnedClockSkew.has(senderPeerId)) {
      warnedClockSkew.add(senderPeerId);
      console.warn("[mail-net] presence clock skew exceeds one minute for peer", senderPeerId);
    }
    return reject("stale timestamp");
  }
  if ((seen.get(senderPeerId) ?? -Infinity) >= p.issuedAt) return reject("replayed timestamp");
  const hello = p as SignedHello;
  if (
    !(await verifySystem(
      hello.pubkey,
      "yore-mail-presence-v2",
      [hello.v, hello.pubkey, hello.peerId, hello.roomId, hello.issuedAt, hello.screenName],
      hello.sig,
    ))
  )
    return reject("bad signature");
  // A second copy may have completed verification while this one awaited crypto.
  if ((seen.get(senderPeerId) ?? -Infinity) >= hello.issuedAt) return reject("replayed timestamp");
  seen.set(senderPeerId, hello.issuedAt);
  return hello;
}
