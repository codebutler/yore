// Durable proof for a Buzz instant message. The body is inside the JWS
// payload, including its nested text/style fields.
import { createProof, verifyProof, type SignedProof } from "./proof.ts";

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
  /** Version of the durable proof required by the legacy wire signature. */
  proofVersion?: number;
}

/** Build the context and content signed by a Buzz IM proof. */
export function imProofPayload(
  fields: ImProofFields,
  signer: string,
): Record<string, unknown> & { signer: string } {
  return { v: 1, type: "yore.buzz.im", signer, ...fields };
}

/** Sign an instant message for durable inspection. */
export function createImProof(fields: ImProofFields, signer: string): Promise<SignedProof> {
  return createProof(imProofPayload(fields, signer));
}

/** Check that a proof signs this exact instant-message envelope. */
export async function verifyImProof(
  proof: SignedProof,
  fields: ImProofFields,
  signer: string,
): Promise<boolean> {
  const result = await verifyProof(proof);
  return (
    result.valid &&
    JSON.stringify(result.payload) === JSON.stringify(imProofPayload(fields, signer))
  );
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
  /** Version of the durable proof required by the legacy wire signature. */
  proofVersion?: number;
}

/** Build the signed content of a room line, including its room. */
export function roomProofPayload(
  room: string,
  fields: RoomProofFields,
): Record<string, unknown> & { signer: string } {
  return { v: 1, type: "yore.buzz.room", signer: fields.fromPubkey, room, ...fields };
}

/** Sign a room line for durable inspection and backfill. */
export function createRoomProof(room: string, fields: RoomProofFields): Promise<SignedProof> {
  return createProof(roomProofPayload(room, fields));
}

/** Check that a proof signs this line in this room. */
export async function verifyRoomProof(
  proof: SignedProof,
  room: string,
  fields: RoomProofFields,
): Promise<boolean> {
  const result = await verifyProof(proof);
  return (
    result.valid &&
    JSON.stringify(result.payload) === JSON.stringify(roomProofPayload(room, fields))
  );
}
