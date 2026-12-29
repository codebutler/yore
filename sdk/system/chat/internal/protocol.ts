// Sign / verify message envelopes, encrypted invites (NIP-44), and
// password-room AES-GCM helpers.
//
// Also the canonical home for Buzz's wire message shapes: the (unsigned)
// payload interfaces below are what net.ts's LobbyActions type and
// presence.ts's broadcast/receive functions build and consume. Buzz's
// protocol has many distinct message shapes (presence, im, ack, read,
// invite, warn, typing, plus the per-room ones rooms.ts owns), so `sign`
// and `verify` — the one shared signing primitive for all of them — are
// generic over the caller's payload type rather than one big enumerated
// union.
//
// Signatures are BIP-340 Schnorr over the system Nostr secp identity
// (see sdk/system/identity.ts). Peer invites use NIP-44 v2 over the same secp
// key; private rooms keep password-derived AES-GCM.

import { isContactCard, type ContactCard } from "../../identity/internal/contact-card.ts";
import { requireCurrent, signBytes, verifyBytes } from "../../identity/internal/keys.ts";
import { identityWorkerTransport } from "../../identity/internal/transport.ts";
type MessageBody = {
  text?: string;
  action?: boolean;
  style?: {
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    color?: string;
    themeColor?: string;
  };
};
import type { SignedProof } from "../../proof.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import {
  canonicalBytes,
  CanonicalJsonError,
  type CanonicalValue,
} from "../../identity/internal/canonical.ts";
import { verifyImProof, verifyRoomProof } from "../../chat-proof.ts";
import { readLocalStorage } from "../../../platform/storage.ts";
export { senderCandidatesForPeer, resolveSignedSender } from "./sender-candidates.ts";
import { nip44 as nip44Raw } from "../../../../vendor/nostr-tools/nostr-tools.mjs";
import { promiseFrom } from "../../../std/promise.ts";

const nip44 = nip44Raw as {
  v2: {
    utils: { getConversationKey: (priv: Uint8Array, pubHex: string) => Uint8Array };
    encrypt: (plaintext: string, conversationKey: Uint8Array) => string;
    decrypt: (payload: string, conversationKey: Uint8Array) => string;
  };
};

const enc = new TextEncoder();
const dec = new TextDecoder();

export async function sign(payload: object, signingPrivateKey: Uint8Array): Promise<string> {
  const bytes = canonicalBytes(payload as CanonicalValue);
  const sig = await signBytes(signingPrivateKey, bytes);
  return bytesToHex(sig);
}

/** `sign` with the user's own key, which stays in the identity service:
 *  what Buzz signs its envelopes with. */
export async function signAsMe(payload: object): Promise<string> {
  const remote = identityWorkerTransport();
  if (remote) return remote.sign(canonicalBytes(payload as CanonicalValue));
  return sign(payload, requireCurrent().signingPrivateKey);
}

/** Adapt a guest's key to the durable proof signer callback. */
export function proofSigner(privateKey: Uint8Array): (bytes: Uint8Array) => Promise<string> {
  return async (bytes) => bytesToHex(await signBytes(privateKey, bytes));
}

export async function verify(
  payload: object,
  sigHex: string,
  signerPubkeyHex: string,
  kind = "envelope",
): Promise<boolean> {
  try {
    const bytes = canonicalBytes(payload as CanonicalValue);
    const sig = hexToBytes(sigHex);
    return await verifyBytes(signerPubkeyHex, bytes, sig);
  } catch (error) {
    if (error instanceof CanonicalJsonError)
      traceChatSignatureReject("non-canonical", signerPubkeyHex, kind);
    return false;
  }
}

// ── Wire message shapes ────────────────────────────────────────────────
// The (unsigned) fields of each lobby-action payload, before `sign()`
// appends `sig`. `Signed<T>` is the actual envelope shape sent over the
// wire (what net.ts's `sendX` actions accept and what `{ ...payload, sig
// }` at each call site produces).

export type Signed<T> = T & { sig: string };

export interface PresencePayload {
  pubkey: string;
  ecdhPubkey: string;
  screenName: string;
  status: string;
  awayMsg: string;
  profile: string;
  rooms: string[];
  nowPlaying: string;
  playingGame: string;
  meetingUntil?: number;
  meetingLabel?: string;
  /** Their My Card, in every hello that is not invisible; an empty card
   *  means they cleared it, and none means no news (older peers send none
   *  and ignore it: the signature covers whatever fields the hello has). */
  card?: ContactCard;
  ts: number;
  /** The key of the computer they are at when it is not their own: that of the
   *  desktop which hosts an IRC or AIM guest. */
  host?: string;
  /** Trystero sender id, signed so another peer cannot replay this presence. */
  peerId: string;
  presenceVersion: 2;
}
export type PresenceEnvelope = Signed<PresencePayload>;

/** A chat message's text and styling, as it rides an IM or room payload
 *  (the shape and its validator live in `sdk/net/chat/message.ts`). */
export type Body = MessageBody;

export interface ImPayload {
  msgId: string;
  body: Body;
  ts: number;
  proofVersion: 1;
  sigv: 2;
  /** Intended recipient pubkey, including for IRC/OSCAR guest routing. */
  toPubkey: string;
}
export type ImEnvelope = Signed<ImPayload> & { proof?: SignedProof };

export function traceChatSignatureReject(reason: string, pubkey: string, kind: string): void {
  try {
    if (readLocalStorage("yore.chat.sigDebug") === "1")
      console.debug("[chat-sig] reject", reason, pubkey.slice(0, 8), kind);
  } catch {
    /* headless or storage disabled */
  }
}

type Checked = { ok: true; pubkey: string } | { ok: false; reject: string };
const rejected = (reason: string, pubkey: string, kind: string): Checked => {
  traceChatSignatureReject(reason, pubkey, kind);
  return { ok: false, reject: reason };
};

const LOBBY_PRESENCE_MAX_AGE_MS = 60_000;
const LOBBY_PRESENCE_MAX_FUTURE_MS = 5 * 60_000;

/** Bind a signed lobby presence to the transport peer that delivered it. */
export async function checkLobbyPresence(
  payload: unknown,
  peerId: string,
  now = Date.now(),
): Promise<Checked> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return rejected("shape", "", "presence");
  const { sig, ...inner } = payload as Record<string, unknown>;
  const pubkey = typeof inner.pubkey === "string" ? inner.pubkey : "";
  if (inner.presenceVersion !== 2) return rejected("legacy", pubkey, "presence");
  if (inner.peerId !== peerId) return rejected("wrong-peer", pubkey, "presence");
  if (
    typeof sig !== "string" ||
    !pubkey ||
    typeof inner.ecdhPubkey !== "string" ||
    typeof inner.screenName !== "string" ||
    typeof inner.status !== "string" ||
    typeof inner.awayMsg !== "string" ||
    typeof inner.profile !== "string" ||
    !Array.isArray(inner.rooms) ||
    !inner.rooms.every((room) => typeof room === "string") ||
    typeof inner.nowPlaying !== "string" ||
    typeof inner.playingGame !== "string" ||
    typeof inner.ts !== "number" ||
    !Number.isFinite(inner.ts) ||
    (inner.card !== undefined && !isContactCard(inner.card)) ||
    (inner.host !== undefined && typeof inner.host !== "string")
  )
    return rejected("shape", pubkey, "presence");
  if (inner.ts < now - LOBBY_PRESENCE_MAX_AGE_MS)
    return rejected("stale-presence", pubkey, "presence");
  if (inner.ts > now + LOBBY_PRESENCE_MAX_FUTURE_MS)
    return rejected("future-ts", pubkey, "presence");
  if (!(await verify(inner, sig, pubkey, "presence")))
    return rejected("bad-sig", pubkey, "presence");
  return { ok: true, pubkey };
}

/** Check the received object, excluding only sig and proof, before consuming it. */
export async function checkImEnvelope(
  payload: unknown,
  candidates: readonly string[],
  me: string | null = null,
): Promise<Checked> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return rejected("shape", "", "im");
  const { sig, proof, ...inner } = payload as Record<string, unknown>;
  const hint = candidates[0] || "";
  if (inner.sigv !== 2) return rejected("legacy", hint, "im");
  if (inner.proofVersion !== 1 || !proof) return rejected("no-proof", hint, "im");
  if (
    typeof sig !== "string" ||
    typeof inner.msgId !== "string" ||
    typeof inner.ts !== "number" ||
    typeof inner.toPubkey !== "string" ||
    !inner.body ||
    typeof inner.body !== "object" ||
    Array.isArray(inner.body)
  )
    return rejected("shape", hint, "im");
  try {
    canonicalBytes(inner as CanonicalValue);
  } catch (error) {
    if (error instanceof CanonicalJsonError) return rejected("non-canonical", hint, "im");
    throw error;
  }
  for (const pubkey of candidates) {
    if (!(await verify(inner, sig, pubkey))) continue;
    if (
      !(await verifyImProof(
        proof as SignedProof,
        inner as unknown as ImPayload & { toPubkey: string },
        pubkey,
      ))
    )
      return rejected("proof-mismatch", pubkey, "im");
    if (me && inner.toPubkey !== me) return rejected("wrong-recipient", pubkey, "im");
    return { ok: true, pubkey };
  }
  return rejected("bad-sig", hint, "im");
}

/** Room line verification is shared by Buzz and the IRC/OSCAR bridge. */
export async function checkRoomLine(payload: unknown, slug: string): Promise<Checked> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return rejected("shape", "", "room");
  const { sig, proof, ...inner } = payload as Record<string, unknown>;
  const pubkey = typeof inner.fromPubkey === "string" ? inner.fromPubkey : "";
  if (inner.sigv !== 2) return rejected("legacy", pubkey, "room");
  if (inner.room !== slug) return rejected("wrong-room", pubkey, "room");
  if (inner.proofVersion !== 1 || !proof) return rejected("no-proof", pubkey, "room");
  if (
    typeof sig !== "string" ||
    !pubkey ||
    typeof inner.msgId !== "string" ||
    typeof inner.ts !== "number" ||
    typeof inner.screenName !== "string" ||
    !inner.body ||
    typeof inner.body !== "object" ||
    Array.isArray(inner.body)
  )
    return rejected("shape", pubkey, "room");
  try {
    canonicalBytes(inner as CanonicalValue);
  } catch (error) {
    if (error instanceof CanonicalJsonError) return rejected("non-canonical", pubkey, "room");
    throw error;
  }
  if (!(await verify(inner, sig, pubkey))) return rejected("bad-sig", pubkey, "room");
  if (
    !(await verifyRoomProof(
      proof as SignedProof,
      slug,
      inner as unknown as Parameters<typeof verifyRoomProof>[2],
    ))
  )
    return rejected("proof-mismatch", pubkey, "room");
  return { ok: true, pubkey };
}

/** Room presence has its own clean-break version and signs the room slug. */
export async function checkRoomPresence(
  payload: unknown,
  slug: string,
  peerId: string,
): Promise<Checked> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return rejected("shape", "", "room-presence");
  const { sig, ...inner } = payload as Record<string, unknown>;
  const pubkey = typeof inner.pubkey === "string" ? inner.pubkey : "";
  if (inner.presenceVersion !== 3) return rejected("legacy", pubkey, "room-presence");
  if (inner.room !== slug) return rejected("wrong-room", pubkey, "room-presence");
  if (inner.peerId !== peerId) return rejected("wrong-peer", pubkey, "room-presence");
  if (
    typeof sig !== "string" ||
    !pubkey ||
    typeof inner.screenName !== "string" ||
    typeof inner.ts !== "number" ||
    !Number.isFinite(inner.ts) ||
    (inner.leaving !== undefined && typeof inner.leaving !== "boolean")
  )
    return rejected("shape", pubkey, "room-presence");
  if (!(await verify(inner, sig, pubkey, "room-presence")))
    return rejected("bad-sig", pubkey, "room-presence");
  return { ok: true, pubkey };
}

export interface AckPayload {
  msgId: string;
  ts: number;
}
export type AckEnvelope = Signed<AckPayload>;

export interface ReadPayload {
  msgIds: string[];
  ts: number;
}
export type ReadEnvelope = Signed<ReadPayload>;

export interface TypingPayload {
  ts: number;
}
export type TypingEnvelope = Signed<TypingPayload>;

export interface WarnPayload {
  targetPubkey: string;
  signerPubkey: string;
  ts: number;
}
export type WarnEnvelope = Signed<WarnPayload>;

// The invite envelope is itself an encrypted blob (see encryptForPeer/
// decryptFromPeer below) — `sig` covers the ciphertext fields, not the
// plaintext invite. Peer ECDH invites use NIP-44 v2 (`v: 2`); password
// rooms use AES-GCM hex (`iv` present, `v` omitted or 1).
export interface InvitePayload {
  ciphertext: string;
  /** AES-GCM IV (hex) for password-room payloads; absent for NIP-44. */
  iv?: string;
  /** 2 = NIP-44; omitted/1 = AES-GCM hex ciphertext. */
  v?: 1 | 2;
}
export type InviteEnvelope = Signed<InvitePayload>;

// Plaintext fields of an invite, before ECDH encryption.
export interface InviteInner {
  roomSlug: string;
  fromName: string | null;
  password: string | null;
  ts: number;
}

export function encryptForPeer(
  payload: InviteInner,
  ourEcdhPrivKey: Uint8Array,
  theirEcdhPubHex: string,
): Promise<InvitePayload> {
  return promiseFrom(() => {
    const conversationKey = nip44.v2.utils.getConversationKey(ourEcdhPrivKey, theirEcdhPubHex);
    const ciphertext = nip44.v2.encrypt(JSON.stringify(payload), conversationKey);
    return { v: 2, ciphertext };
  });
}

/** `encryptForPeer` from the user's own key. */
export function encryptForPeerAsMe(
  payload: InviteInner,
  theirEcdhPubHex: string,
): Promise<InvitePayload> {
  return encryptForPeer(payload, requireCurrent().ecdhPrivateKey, theirEcdhPubHex);
}

/** `decryptFromPeer` with the user's own key. */
export function decryptFromPeerAsMe(
  envelope: InvitePayload,
  theirEcdhPubHex: string,
): Promise<unknown> {
  return decryptFromPeer(envelope, requireCurrent().ecdhPrivateKey, theirEcdhPubHex);
}

// The decrypted result is peer-controlled plaintext (a malicious holder
// of a valid ECDH key could send anything shaped like JSON), so this
// returns `unknown` — callers narrow before trusting fields, same as
// index.ts's existing `!inner || !inner.roomSlug` guard.
export async function decryptFromPeer(
  envelope: InvitePayload,
  ourEcdhPrivKey: Uint8Array,
  theirEcdhPubHex: string,
): Promise<unknown> {
  const conversationKey = nip44.v2.utils.getConversationKey(ourEcdhPrivKey, theirEcdhPubHex);
  // Prefer NIP-44 when marked, or when no AES-GCM iv is present (v2 shape).
  if (envelope.v === 2 || !envelope.iv) {
    const pt = nip44.v2.decrypt(envelope.ciphertext, conversationKey);
    return JSON.parse(pt);
  }
  // Legacy AES-GCM hex envelope (pre-NIP-44 cutover) — still decryptable
  // so an in-flight invite from an older peer isn't silently dropped.
  const { ecdhSharedSecret } = await import("../../identity/internal/keys.ts");
  const bits = await ecdhSharedSecret(ourEcdhPrivKey, theirEcdhPubHex);
  const baseKey = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: enc.encode("invite"),
      info: enc.encode("yore-buzz-1"),
    },
    baseKey,
    { name: "AES-GCM", length: 128 },
    false,
    ["decrypt"],
  );
  const iv = hexToBytes(envelope.iv);
  const ct = hexToBytes(envelope.ciphertext);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  return JSON.parse(dec.decode(pt));
}

// Same "peer-controlled plaintext" reasoning as decryptFromPeer above —
// callers narrow before trusting fields.
export async function decryptWithKey(envelope: InvitePayload, key: CryptoKey): Promise<unknown> {
  if (!envelope.iv) throw new Error("AES-GCM envelope missing iv");
  const iv = hexToBytes(envelope.iv);
  const ct = hexToBytes(envelope.ciphertext);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  return JSON.parse(dec.decode(pt));
}

// Generate a v4-ish UUID without pulling in a dep. Good enough for msgIds.
export function newMsgId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const version = b[6],
    variant = b[8];
  if (version === undefined || variant === undefined)
    throw new RangeError("UUID buffer is incomplete");
  b[6] = (version & 0x0f) | 0x40;
  b[8] = (variant & 0x3f) | 0x80;
  const h = bytesToHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}
