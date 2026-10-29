import { mailNetDebug } from "./net-debug.ts";
import { signBytes, verifyBytes } from "../../identity/internal/keys.ts";
import { SYSTEM_SIGNING_PREFIX } from "../../identity/internal/signing-domain.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";

const MAX_AGE_MS = 60_000;
const PUBKEY = /^[0-9a-f]{64}$/;
const SIGNATURE = /^[0-9a-f]{128}$/;
const MAX_SCREEN_NAME_LENGTH = 128;
const enc = new TextEncoder();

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
  return enc.encode(
    SYSTEM_SIGNING_PREFIX +
      JSON.stringify([
        "yore-mail-presence-v2",
        fields.v,
        fields.pubkey,
        fields.peerId,
        fields.roomId,
        fields.issuedAt,
        fields.screenName,
      ]),
  );
}

export async function signHello(
  identity: { signingPubkey: string; signingPrivateKey: Uint8Array; screenName: string | null },
  peerId: string,
  roomId: string,
  issuedAt = Date.now(),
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
    sig: bytesToHex(await signBytes(identity.signingPrivateKey, helloTranscript(fields))),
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
  if (!(await verifyBytes(hello.pubkey, helloTranscript(hello), hexToBytes(hello.sig))))
    return reject("bad signature");
  // A second copy may have completed verification while this one awaited crypto.
  if ((seen.get(senderPeerId) ?? -Infinity) >= hello.issuedAt) return reject("replayed timestamp");
  seen.set(senderPeerId, hello.issuedAt);
  return hello;
}
