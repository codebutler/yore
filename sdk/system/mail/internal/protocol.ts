import { StoredEnvelope } from "./mail-model.ts";
import { requireCurrent, signBytes, verifyBytes } from "../../identity/internal/keys.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { createProof, verifyProof, type SignedProof } from "../../proof.ts";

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
  return JSON.stringify(subset, Object.keys(subset).sort());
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

// A StoredEnvelope that has been signed and is ready to go over the wire —
// from/to/msgId/sig are guaranteed present (the base StoredEnvelope leaves
// them optional since a Drafts-folder envelope may not have them yet). This
// is the canonical shape net.ts sends/receives on the `mail` action and
// store.ts persists once queued in Outbox/Inbox/Sent.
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
  try {
    const bytes = enc.encode(canonicalSigned(envelope));
    const sig = hexToBytes(envelope.sig);
    if (!(await verifyBytes(envelope.from, bytes, sig))) return false;
    return envelope.v === 2 ? verifyMailProof(envelope) : !envelope.proof;
  } catch {
    return false;
  }
}

export function newMsgId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = bytesToHex(b);
  return `${h.substr(0, 8)}-${h.substr(8, 4)}-${h.substr(12, 4)}-${h.substr(16, 4)}-${h.substr(20, 12)}`;
}
