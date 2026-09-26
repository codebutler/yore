// Authenticated net-fs/YoreNet roster announcements. The long-term machine
// key signs the ephemeral Trystero peer id so a participant cannot advertise
// another machine's pubkey, or replay that machine's hello from its own
// connection.

import { signBytes, verifyBytes } from "../../identity/internal/keys.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { PROTOCOL_VERSION } from "./protocol.ts";

const enc = new TextEncoder();
const PUBKEY_RE = /^[0-9a-f]{64}$/;
const SIG_RE = /^[0-9a-f]{128}$/;

export interface HelloBody {
  v: number;
  hostname: string;
  pubkey: string;
  peerId: string;
  ts: number;
}

export interface SignedHello extends HelloBody {
  sig: string;
}

function message(body: HelloBody): Uint8Array {
  return enc.encode(JSON.stringify([body.v, body.hostname, body.pubkey, body.peerId, body.ts]));
}

export async function signHello(
  body: HelloBody,
  signingPrivateKey: Uint8Array,
): Promise<SignedHello> {
  return { ...body, sig: bytesToHex(await signBytes(signingPrivateKey, message(body))) };
}

export async function verifyHello(
  payload: unknown,
  transportPeerId: string,
): Promise<SignedHello | null> {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Partial<SignedHello>;
  if (p.v !== PROTOCOL_VERSION) return null;
  if (typeof p.hostname !== "string" || p.hostname.length === 0) return null;
  if (typeof p.pubkey !== "string" || !PUBKEY_RE.test(p.pubkey)) return null;
  if (typeof p.peerId !== "string" || p.peerId !== transportPeerId) return null;
  if (typeof p.ts !== "number" || !Number.isFinite(p.ts)) return null;
  if (typeof p.sig !== "string" || !SIG_RE.test(p.sig)) return null;

  const body: HelloBody = {
    v: p.v,
    hostname: p.hostname,
    pubkey: p.pubkey,
    peerId: p.peerId,
    ts: p.ts,
  };
  if (!(await verifyBytes(body.pubkey, message(body), hexToBytes(p.sig)))) return null;
  return { ...body, sig: p.sig };
}
