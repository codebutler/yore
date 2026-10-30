import { expect, test } from "bun:test";
import { bytesToHex } from "../std/hex.ts";
import { generateKeypair, signBytes } from "./identity/internal/keys.ts";
import { createProof } from "./proof.ts";
import {
  imProofPayload,
  roomProofPayload,
  verifyImProof,
  verifyRoomProof,
  refreshedImProof,
  storedChatSigvMatches,
  checkRoomBackfillLine,
} from "./chat-proof.ts";

test("Buzz proofs bind nested text, recipient, and room", async () => {
  const key = generateKeypair();
  const signer = async (bytes: Uint8Array) => bytesToHex(await signBytes(key.nostrPrivKey, bytes));
  const im = {
    msgId: "one",
    body: { text: "Hello", style: { bold: true } },
    ts: 1000,
    toPubkey: "a".repeat(64),
  };
  const imProof = await createProof(imProofPayload(im, key.nostrPubkey), signer);
  expect(await verifyImProof(imProof, im, key.nostrPubkey)).toBe(true);
  expect(
    await verifyImProof(imProof, { ...im, body: { ...im.body, text: "Changed" } }, key.nostrPubkey),
  ).toBe(false);
  expect(await verifyImProof(imProof, { ...im, toPubkey: "b".repeat(64) }, key.nostrPubkey)).toBe(
    false,
  );
  const room = {
    msgId: "two",
    fromPubkey: key.nostrPubkey,
    screenName: "Alice",
    body: { text: "Hi" },
    ts: 1000,
  };
  const roomProof = await createProof(roomProofPayload("lobby", room), signer);
  expect(await verifyRoomProof(roomProof, "lobby", room)).toBe(true);
  expect(await verifyRoomProof(roomProof, "other", room)).toBe(false);
});

test("queued legacy IM gets a v2 proof before retrying delivery", async () => {
  const key = generateKeypair();
  const signer = async (bytes: Uint8Array) => bytesToHex(await signBytes(key.nostrPrivKey, bytes));
  const fields = {
    msgId: "queued-before-upgrade",
    body: { text: "still deliver me", style: { bold: true } },
    ts: 1234,
    toPubkey: "b".repeat(64),
    proofVersion: 1 as const,
    sigv: 2 as const,
  };
  const { sigv: _sigv, ...legacyFields } = fields;
  const legacy = await createProof(imProofPayload(legacyFields, key.nostrPubkey), signer);
  const refreshed = await refreshedImProof(legacy, fields, key.nostrPubkey, signer);
  expect(refreshed).not.toEqual(legacy);
  expect(await verifyImProof(refreshed, fields, key.nostrPubkey)).toBe(true);
  expect(await refreshedImProof(refreshed, fields, key.nostrPubkey, signer)).toEqual(refreshed);
});

test("stored v1 proofs remain inspectable while unknown versions do not", () => {
  expect(storedChatSigvMatches(undefined)).toBe(true);
  expect(storedChatSigvMatches(2)).toBe(true);
  expect(storedChatSigvMatches(1)).toBe(false);
  expect(storedChatSigvMatches(3)).toBe(false);
});

test("a proof from another key cannot attribute a backfill line to Alice", async () => {
  const alice = generateKeypair();
  const mallory = generateKeypair();
  const signer = async (bytes: Uint8Array) =>
    bytesToHex(await signBytes(mallory.nostrPrivKey, bytes));
  const line = {
    msgId: "forged",
    ts: 44,
    fromPubkey: alice.nostrPubkey,
    screenName: "Alice",
    body: { text: "Mallory wrote this" },
    proofVersion: 1,
    room: "lobby",
    sigv: 2 as const,
    signer: mallory.nostrPubkey,
  };
  const proof = await createProof(roomProofPayload("lobby", line), signer);
  expect(await verifyRoomProof(proof, "lobby", line)).toBe(false);
  expect(await checkRoomBackfillLine({ ...line, proof }, "lobby")).toBe("bad-sig");

  const { signer: _roomSigner, ...cleanLine } = line;
  const extra = { ...cleanLine, note: "not a room-line field" };
  const aliceSigner = async (bytes: Uint8Array) =>
    bytesToHex(await signBytes(alice.nostrPrivKey, bytes));
  const extraProof = await createProof(roomProofPayload("lobby", extra), aliceSigner);
  expect(await verifyRoomProof(extraProof, "lobby", extra)).toBe(false);
});

test("IM proof cannot override its claimed signer or add wire fields", async () => {
  const alice = generateKeypair();
  const mallory = generateKeypair();
  const signer = async (bytes: Uint8Array) =>
    bytesToHex(await signBytes(mallory.nostrPrivKey, bytes));
  const fields = {
    msgId: "im-1",
    body: { text: "forged" },
    ts: 44,
    toPubkey: "b".repeat(64),
    signer: mallory.nostrPubkey,
  };
  const proof = await createProof(imProofPayload(fields, alice.nostrPubkey), signer);
  expect(await verifyImProof(proof, fields, alice.nostrPubkey)).toBe(false);

  const { signer: _imSigner, ...cleanFields } = fields;
  const extra = { ...cleanFields, note: "not an IM field" };
  const aliceSigner = async (bytes: Uint8Array) =>
    bytesToHex(await signBytes(alice.nostrPrivKey, bytes));
  const extraProof = await createProof(imProofPayload(extra, alice.nostrPubkey), aliceSigner);
  expect(await verifyImProof(extraProof, extra, alice.nostrPubkey)).toBe(false);
});
