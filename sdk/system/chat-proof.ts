// Durable proof for a Buzz instant message. The body is inside the JWS
// payload, including its nested text/style fields.
import { createProof, verifyProof, type SignedProof } from "./proof.ts";

const IM_PROOF_KEYS = new Set(["msgId", "body", "ts", "toPubkey", "proofVersion", "sigv"]);
const ROOM_PROOF_KEYS = new Set([
  "msgId",
  "ts",
  "fromPubkey",
  "screenName",
  "body",
  "proofVersion",
  "room",
  "sigv",
]);

function hasOnlyKeys(value: object, keys: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => keys.has(key));
}

/** The message fields a Buzz instant-message proof covers. */
export interface ImProofFields {
  /** Message identifier. */
  msgId: string;
  /** Complete message body, including text and style. */
  body: object;
  /** Sender's timestamp. */
  ts: number;
  /** Intended recipient's public key. */
  toPubkey: string;
  /** Version of the durable proof required by the v2 wire envelope. */
  proofVersion?: number;
  sigv?: 2;
}

/** Build the context and content signed by a Buzz IM proof. */
export function imProofPayload(
  fields: ImProofFields,
  signer: string,
): Record<string, unknown> & { signer: string } {
  return { v: 1, type: "yore.buzz.im", signer, ...fields };
}

/** Sign an instant message for durable inspection. */
export function createImProof(
  fields: ImProofFields,
  signer: string,
  sign?: (bytes: Uint8Array) => Promise<string>,
): Promise<SignedProof> {
  return createProof(imProofPayload(fields, signer), sign);
}

/** Check that a proof signs this exact instant-message envelope. */
export async function verifyImProof(
  proof: SignedProof,
  fields: ImProofFields,
  signer: string,
): Promise<boolean> {
  if (!hasOnlyKeys(fields, IM_PROOF_KEYS)) return false;
  const result = await verifyProof(proof);
  return (
    result.valid &&
    result.signer === signer &&
    result.payload?.signer === signer &&
    JSON.stringify(result.payload) === JSON.stringify(imProofPayload(fields, signer))
  );
}

/** Keep a queued proof only when it signs the exact envelope about to be sent. */
export async function refreshedImProof(
  stored: SignedProof | undefined,
  fields: ImProofFields,
  signer: string,
  sign?: (bytes: Uint8Array) => Promise<string>,
): Promise<SignedProof> {
  if (stored && (await verifyImProof(stored, fields, signer))) return stored;
  return createImProof(fields, signer, sign);
}

/** Wire v2 is mandatory for receipt, but older valid proofs remain inspectable. */
export function storedChatSigvMatches(sigv: unknown): boolean {
  return sigv === undefined || sigv === 2;
}

/** The signed fields of a Buzz room line. */
export interface RoomProofFields {
  /** Line identifier. */
  msgId: string;
  /** Author's public key. */
  fromPubkey: string;
  /** Author's screen name at send time. */
  screenName: string;
  /** Complete line body. */
  body: object;
  /** Sender's timestamp. */
  ts: number;
  /** Version of the durable proof required by the v2 wire envelope. */
  proofVersion?: number;
  room?: string;
  sigv?: 2;
}

/** Build the signed content of a room line, including its room. */
export function roomProofPayload(
  room: string,
  fields: RoomProofFields,
): Record<string, unknown> & { signer: string } {
  if (fields.room !== undefined && fields.room !== room)
    throw new Error("Room proof slug mismatch");
  return { v: 1, type: "yore.buzz.room", signer: fields.fromPubkey, room, ...fields };
}

/** Rebuild a backfill line in the sender's field order for proof comparison. */
export function roomLineFromProofPayload(p: Record<string, unknown>): RoomProofFields {
  return {
    msgId: p.msgId as string,
    ts: p.ts as number,
    fromPubkey: p.fromPubkey as string,
    screenName: p.screenName as string,
    body: p.body as object,
    proofVersion: p.proofVersion as number,
    room: p.room as string,
    sigv: p.sigv as 2,
  };
}

/** Sign a room line for durable inspection and backfill. */
export function createRoomProof(
  room: string,
  fields: RoomProofFields,
  sign?: (bytes: Uint8Array) => Promise<string>,
): Promise<SignedProof> {
  return createProof(roomProofPayload(room, fields), sign);
}

/** Check that a proof signs this line in this room. */
export async function verifyRoomProof(
  proof: SignedProof,
  room: string,
  fields: RoomProofFields,
): Promise<boolean> {
  if (!hasOnlyKeys(fields, ROOM_PROOF_KEYS)) return false;
  if (fields.room !== undefined && fields.room !== room) return false;
  const result = await verifyProof(proof);
  return (
    result.valid &&
    result.signer === fields.fromPubkey &&
    result.payload?.signer === fields.fromPubkey &&
    JSON.stringify(result.payload) === JSON.stringify(roomProofPayload(room, fields))
  );
}

/** A backfilled line is accepted only with a proof for its exact room and fields. */
export async function checkRoomBackfillLine(
  line: RoomProofFields & { proof?: SignedProof },
  room: string,
): Promise<"no-proof" | "bad-sig" | null> {
  if (!line.proof) return "no-proof";
  const { proof, ...fields } = line;
  return (await verifyRoomProof(proof, room, fields)) ? null : "bad-sig";
}
