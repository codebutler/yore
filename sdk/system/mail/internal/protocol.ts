import {
  signSystem,
  systemTranscript,
  verifySystem,
} from "../../identity/internal/system-signature.ts";
import {
  SealError,
  isSealedBoxShape,
  openSealedAsMe,
  sealFor,
  type SealedBox,
} from "../../identity/internal/sealed-box.ts";
import { StoredEnvelope } from "./mail-model.ts";
import { requireCurrent, signBytes, verifyBytes } from "../../identity/internal/keys.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { createProof, verifyProof, type SignedProof } from "../../proof.ts";
import { canonicalJson, type CanonicalValue } from "../../identity/internal/canonical.ts";

const enc = new TextEncoder();

const SIGNED_FIELDS: (keyof StoredEnvelope)[] = [
  "v",
  "msgId",
  "from",
  "to",
  "subject",
  "body",
  "sentAt",
];

function canonicalSigned(envelope: StoredEnvelope): string {
  const subset: Record<string, unknown> = {};
  for (const k of SIGNED_FIELDS) subset[k] = envelope[k];
  return canonicalJson(subset as CanonicalValue);
}

export function mailProofPayload(
  envelope: StoredEnvelope,
): Record<string, unknown> & { signer: string } {
  return {
    v: 1,
    type: "yore.mail.letter",
    signer: envelope.from || "",
    msgId: envelope.msgId || "",
    from: envelope.from || "",
    fromName: envelope.fromName || "",
    to: envelope.to || "",
    toName: envelope.toName || "",
    subject: envelope.subject || "",
    body: envelope.body || "",
    sentAt: envelope.sentAt || 0,
    kind: envelope.kind || "",
  };
}

export async function createMailProof(
  envelope: StoredEnvelope,
  signingPrivateKey: Uint8Array,
): Promise<SignedProof> {
  return createProof(mailProofPayload(envelope), async (bytes) =>
    bytesToHex(await signBytes(signingPrivateKey, bytes)),
  );
}

export async function verifyMailProof(envelope: StoredEnvelope): Promise<boolean> {
  if (!envelope.proof) return false;
  const result = await verifyProof(envelope.proof);
  return (
    result.valid && JSON.stringify(result.payload) === JSON.stringify(mailProofPayload(envelope))
  );
}

export async function signEnvelope(
  envelope: StoredEnvelope,
  signingPrivateKey: Uint8Array,
): Promise<string> {
  const bytes = enc.encode(canonicalSigned(envelope));
  const sig = await signBytes(signingPrivateKey, bytes);
  return bytesToHex(sig);
}

/** `signEnvelope` with the user's own key, which stays in the identity
 *  service (Mail's compose window signs through this). */
export function signEnvelopeAsMe(envelope: StoredEnvelope): Promise<string> {
  return signEnvelope(envelope, requireCurrent().signingPrivateKey);
}

// A StoredEnvelope that has been signed and is ready for delivery —
// from/to/msgId/sig are guaranteed present (the base StoredEnvelope leaves
// them optional since a Drafts-folder envelope may not have them yet). This
// is the canonical shape stored in Outbox/Inbox/Sent. net.ts seals an
// allow-listed copy for the `mail` action.
export interface SignedMailEnvelope extends StoredEnvelope {
  from: string;
  to: string;
  msgId: string;
  sig: string;
  fromName?: string;
}

// Type guard for a raw incoming P2P payload before it's trusted as a
// SignedMailEnvelope — the wire only carries structurally-typed data (no
// runtime enforcement from the sender), so callers narrow with this at the
// boundary rather than asserting the shape.
export function isSignedMailEnvelope(v: unknown): v is SignedMailEnvelope {
  if (!v || typeof v !== "object") return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.from === "string" &&
    typeof e.to === "string" &&
    typeof e.msgId === "string" &&
    typeof e.sig === "string"
  );
}

export async function verifyEnvelope(envelope: SignedMailEnvelope): Promise<boolean> {
  // All delivered letters must carry the proof that binds display fields.
  // A legacy signature alone covers only SIGNED_FIELDS above.
  if (envelope.v !== 2 || !envelope.proof) return false;
  try {
    const bytes = enc.encode(canonicalSigned(envelope));
    const sig = hexToBytes(envelope.sig);
    if (!(await verifyBytes(envelope.from, bytes, sig))) return false;
    return verifyMailProof(envelope);
  } catch {
    return false;
  }
}

/** Re-sign a queued letter from an older build before it leaves the Outbox.
 * Inbox and Sent records are historical copies and are never rewritten. */
export async function upgradeOutboxLetter(
  envelope: SignedMailEnvelope,
  myPubkey: string,
  signingPrivateKey: Uint8Array,
): Promise<SignedMailEnvelope> {
  if (envelope.from !== myPubkey || envelope.v !== 1)
    throw new Error("legacy Outbox letter is not mine or has an unknown version");
  if (
    !(await verifyBytes(
      envelope.from,
      enc.encode(canonicalSigned(envelope)),
      hexToBytes(envelope.sig),
    ))
  )
    throw new Error("legacy Outbox signature is invalid");
  // v1 did not authenticate display names or program kind. Do not turn those
  // editable Outbox fields into a new proof under the user's key.
  const upgraded: SignedMailEnvelope = {
    ...envelope,
    v: 2,
    fromName: undefined,
    toName: undefined,
    kind: undefined,
  };
  upgraded.sig = await signEnvelope(upgraded, signingPrivateKey);
  upgraded.proof = await createMailProof(upgraded, signingPrivateKey);
  return upgraded;
}

export function newMsgId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const version = b[6],
    variant = b[8];
  if (version === undefined || variant === undefined)
    throw new RangeError("UUID buffer is incomplete");
  b[6] = (version & 0x0f) | 0x40;
  b[8] = (variant & 0x3f) | 0x80;
  const h = bytesToHex(b);
  return `${h.substr(0, 8)}-${h.substr(8, 4)}-${h.substr(12, 4)}-${h.substr(16, 4)}-${h.substr(20, 12)}`;
}

export const LETTER_LABEL = "yore-mail-letter-sealed-v1";
const ACK_REFERENCE_LABEL = "yore-mail-ack-ref-v1";
const PUBKEY = /^[0-9a-f]{64}$/;
const SIGNATURE = /^[0-9a-f]{128}$/;
const WIRE_FIELDS = [
  "v",
  "msgId",
  "from",
  "fromName",
  "to",
  "toName",
  "subject",
  "body",
  "sentAt",
  "kind",
  "sig",
  "proof",
] as const;

export interface SealedLetter extends SealedBox {
  readonly v: 3;
  readonly to: string;
}

export interface SignedAck {
  readonly v: 2;
  readonly msgId: string;
  readonly from: string;
  readonly to: string;
  readonly letterRef: string;
  readonly ackedAt: number;
  readonly sig: string;
}

export function wireLetter(envelope: SignedMailEnvelope): SignedMailEnvelope {
  const inner: Record<string, unknown> = {};
  for (const field of WIRE_FIELDS) {
    if (envelope[field] !== undefined) inner[field] = envelope[field];
  }
  return inner as SignedMailEnvelope;
}

export async function sealLetter(envelope: SignedMailEnvelope): Promise<SealedLetter> {
  const to = envelope.to;
  const box = await sealFor(to, enc.encode(JSON.stringify(wireLetter(envelope))), LETTER_LABEL, [
    3,
    to,
  ]);
  return { v: 3, to, ...box };
}

export async function openLetter(
  payload: unknown,
  open: (box: SealedBox, to: string) => Promise<Uint8Array>,
  me: string,
): Promise<{ inner: SignedMailEnvelope; bytes: number } | { reject: string; detail?: string }> {
  if (
    payload &&
    typeof payload === "object" &&
    (payload as { v?: unknown }).v !== 3 &&
    ("body" in payload || "sig" in payload)
  )
    return { reject: "unsealed letter refused" };
  if (!payload || typeof payload !== "object") return { reject: "malformed" };
  const outer = payload as Partial<SealedLetter>;
  const to = outer.to;
  if (outer.v !== 3 || typeof to !== "string" || !PUBKEY.test(to) || !isSealedBoxShape(outer))
    return { reject: "malformed" };
  if (to !== me) return { reject: "not for me" };
  let bytes: Uint8Array;
  try {
    bytes = await open({ epk: outer.epk, iv: outer.iv, ct: outer.ct }, to);
  } catch (error) {
    const detail =
      error instanceof SealError
        ? error.debugCause || error.message
        : error instanceof Error
          ? `${error.name}: ${error.message}`
          : String(error);
    return { reject: "open failed", detail };
  }
  let inner: unknown;
  try {
    inner = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { reject: "bad inner" };
  }
  if (
    !isSignedMailEnvelope(inner) ||
    !inner ||
    typeof inner !== "object" ||
    Object.keys(inner).some((key) => !WIRE_FIELDS.includes(key as (typeof WIRE_FIELDS)[number]))
  )
    return { reject: "bad inner" };
  if (inner.to !== to) return { reject: "inner/outer recipient mismatch" };
  if (inner.v !== 2) return { reject: "legacy inner letter" };
  if (!inner.proof) return { reject: "proof required" };
  if (!(await verifyEnvelope(inner))) return { reject: "bad signature" };
  return { inner, bytes: bytes.length };
}

export function openLetterAsMe(payload: unknown, me: string): ReturnType<typeof openLetter> {
  return openLetter(payload, (box, to) => openSealedAsMe(box, LETTER_LABEL, [3, to]), me);
}

export async function ackReference(letterSig: string): Promise<string> {
  const signature = hexToBytes(letterSig);
  if (signature.length !== 64 || !SIGNATURE.test(letterSig))
    throw new Error("invalid letter signature");
  const label = enc.encode(ACK_REFERENCE_LABEL);
  const input = new Uint8Array(label.length + signature.length);
  input.set(label);
  input.set(signature, label.length);
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", input)));
}

export function ackTranscript(
  ack: Pick<SignedAck, "v" | "msgId" | "from" | "to" | "letterRef" | "ackedAt">,
): Uint8Array {
  return systemTranscript("yore-mail-ack-v2", [
    ack.v,
    ack.msgId,
    ack.from,
    ack.to,
    ack.letterRef,
    ack.ackedAt,
  ]);
}

export async function buildAck(
  inner: SignedMailEnvelope,
  sign: (message: Uint8Array) => Promise<Uint8Array>,
  ackedAt = Date.now(),
): Promise<SignedAck> {
  const fields = {
    v: 2 as const,
    msgId: inner.msgId,
    from: inner.to,
    to: inner.from,
    letterRef: await ackReference(inner.sig),
    ackedAt,
  };
  return { ...fields, sig: bytesToHex(await sign(ackTranscript(fields))) };
}

export function buildAckAsMe(inner: SignedMailEnvelope, ackedAt = Date.now()): Promise<SignedAck> {
  return (async () => {
    const fields = {
      v: 2 as const,
      msgId: inner.msgId,
      from: inner.to,
      to: inner.from,
      letterRef: await ackReference(inner.sig),
      ackedAt,
    };
    return {
      ...fields,
      sig: await signSystem(fields.from, "yore-mail-ack-v2", [
        fields.v,
        fields.msgId,
        fields.from,
        fields.to,
        fields.letterRef,
        fields.ackedAt,
      ]),
    };
  })();
}

export async function checkAck(
  payload: unknown,
  peerId: string,
  pending: { target: string | symbol; to: string; letterSig: string } | undefined,
  me: string,
  verify: (pubkey: string, ack: SignedAck) => Promise<boolean>,
): Promise<"ok" | string> {
  if (!payload || typeof payload !== "object") return "malformed ack";
  const ack = payload as Partial<SignedAck>;
  if (
    ack.v !== 2 ||
    typeof ack.msgId !== "string" ||
    ack.msgId.length > 128 ||
    typeof ack.from !== "string" ||
    !PUBKEY.test(ack.from) ||
    typeof ack.to !== "string" ||
    !PUBKEY.test(ack.to) ||
    typeof ack.letterRef !== "string" ||
    !PUBKEY.test(ack.letterRef) ||
    typeof ack.sig !== "string" ||
    !SIGNATURE.test(ack.sig) ||
    !Number.isSafeInteger(ack.ackedAt)
  )
    return "malformed ack";
  if (!pending) return "no pending letter";
  if (peerId !== pending.target) return "ack from another peer";
  if (
    ack.to !== me ||
    ack.from !== pending.to ||
    ack.letterRef !== (await ackReference(pending.letterSig))
  )
    return "ack does not match letter";
  if (!(await verify(pending.to, ack as SignedAck))) return "bad ack signature";
  return "ok";
}

export function checkAckAsMe(
  payload: unknown,
  peerId: string,
  pending: { target: string | symbol; to: string; letterSig: string } | undefined,
  me: string,
): Promise<"ok" | string> {
  return checkAck(payload, peerId, pending, me, (pubkey, ack) =>
    verifySystem(
      pubkey,
      "yore-mail-ack-v2",
      [ack.v, ack.msgId, ack.from, ack.to, ack.letterRef, ack.ackedAt],
      ack.sig,
    ),
  );
}

export async function inboxDisposition(
  existing: StoredEnvelope | undefined,
  incoming: SignedMailEnvelope,
): Promise<"store" | "reack" | "collision"> {
  if (!existing) return "store";
  if (existing.sig === incoming.sig) return "reack";
  if (existing.v !== 1 || incoming.v !== 2 || typeof existing.sig !== "string") return "collision";
  // An ack may have been lost before the sender upgraded its v1 Outbox copy.
  // Compare the fields authenticated by v1, then authenticate its signature.
  const sameContent = SIGNED_FIELDS.filter((field) => field !== "v").every(
    (field) => existing[field] === incoming[field],
  );
  if (!sameContent) return "collision";
  try {
    return (await verifyBytes(
      incoming.from,
      enc.encode(canonicalSigned(existing)),
      hexToBytes(existing.sig),
    ))
      ? "reack"
      : "collision";
  } catch {
    return "collision";
  }
}
