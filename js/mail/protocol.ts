import { MailEnvelope } from "../apps/mail/mail-model.ts";
import { bytesToHex, hexToBytes } from "./identity.ts";

const enc = new TextEncoder();

const SIGNED_FIELDS: (keyof MailEnvelope)[] = [
  "v",
  "msgId",
  "from",
  "to",
  "subject",
  "body",
  "sentAt",
];

function canonicalSigned(envelope: MailEnvelope): string {
  const subset: Record<string, unknown> = {};
  for (const k of SIGNED_FIELDS) subset[k] = envelope[k];
  return JSON.stringify(subset, Object.keys(subset).sort());
}

export async function signEnvelope(
  envelope: MailEnvelope,
  signingPrivateKey: CryptoKey,
): Promise<string> {
  const bytes = enc.encode(canonicalSigned(envelope));
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, signingPrivateKey, bytes);
  return bytesToHex(new Uint8Array(sig));
}

const verifyKeyCache = new Map<string, CryptoKey>();

async function importVerifyKey(pubkeyHex: string): Promise<CryptoKey> {
  const cached = verifyKeyCache.get(pubkeyHex);
  if (cached) return cached;
  const key = await crypto.subtle.importKey(
    "raw",
    hexToBytes(pubkeyHex),
    { name: "Ed25519" },
    true,
    ["verify"],
  );
  verifyKeyCache.set(pubkeyHex, key);
  return key;
}

// A MailEnvelope that has been signed and is ready to go over the wire —
// from/to/msgId/sig are guaranteed present (the base MailEnvelope leaves
// them optional since a Drafts-folder envelope may not have them yet). This
// is the canonical shape net.ts sends/receives on the `mail` action and
// store.ts persists once queued in Outbox/Inbox/Sent.
export interface SignedMailEnvelope extends MailEnvelope {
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
    const key = await importVerifyKey(envelope.from);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, bytes);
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
