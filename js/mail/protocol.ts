import { MailEnvelope } from "../apps/mail/mail-model.ts";
import { bytesToHex, hexToBytes } from "./identity.ts";

const enc = new TextEncoder();

const SIGNED_FIELDS = ["v", "msgId", "from", "to", "subject", "body", "sentAt"];

function canonicalSigned(envelope: { [x: string]: any }) {
  const subset: Record<string, any> = {};
  for (const k of SIGNED_FIELDS) subset[k] = envelope[k];
  return JSON.stringify(subset, Object.keys(subset).sort());
}

export async function signEnvelope(envelope: MailEnvelope, signingPrivateKey: CryptoKey) {
  const bytes = enc.encode(canonicalSigned(envelope));
  const sig = await crypto.subtle.sign({ name: "Ed25519" }, signingPrivateKey, bytes);
  return bytesToHex(new Uint8Array(sig));
}

const verifyKeyCache = new Map();

async function importVerifyKey(pubkeyHex: string) {
  let key = verifyKeyCache.get(pubkeyHex);
  if (key) return key;
  key = await crypto.subtle.importKey("raw", hexToBytes(pubkeyHex), { name: "Ed25519" }, true, [
    "verify",
  ]);
  verifyKeyCache.set(pubkeyHex, key);
  return key;
}

export async function verifyEnvelope(envelope: {
  from: any;
  to?: any;
  msgId?: any;
  sig: any;
  fromName?: any;
}) {
  try {
    const bytes = enc.encode(canonicalSigned(envelope));
    const sig = hexToBytes(envelope.sig);
    const key = await importVerifyKey(envelope.from);
    return await crypto.subtle.verify({ name: "Ed25519" }, key, sig, bytes);
  } catch {
    return false;
  }
}

export function newMsgId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = bytesToHex(b);
  return `${h.substr(0, 8)}-${h.substr(8, 4)}-${h.substr(12, 4)}-${h.substr(16, 4)}-${h.substr(20, 12)}`;
}
