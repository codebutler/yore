import { expect, test } from "bun:test";
import { generateKeypair } from "../../identity/internal/keys.ts";
import { createMailProof, signEnvelope, upgradeOutboxLetter, verifyEnvelope } from "./protocol.ts";

test("Mail proof binds display names and message kind beyond the legacy delivery signature", async () => {
  const key = generateKeypair();
  const envelope = {
    v: 2,
    msgId: "test-id",
    from: key.nostrPubkey,
    fromName: "Alice",
    to: "a".repeat(64),
    toName: "Bob",
    subject: "Hello",
    body: "Lunch?",
    sentAt: 1000,
    kind: "letter",
    sig: "",
  };
  envelope.sig = await signEnvelope(envelope, key.nostrPrivKey);
  const signed = { ...envelope, proof: await createMailProof(envelope, key.nostrPrivKey) };
  expect(await verifyEnvelope(signed)).toBe(true);
  expect(await verifyEnvelope({ ...signed, body: "Changed" })).toBe(false);
  expect(await verifyEnvelope({ ...signed, fromName: "Mallory" })).toBe(false);
  expect(await verifyEnvelope({ ...signed, kind: "other" })).toBe(false);
  expect(await verifyEnvelope({ ...envelope, proof: undefined })).toBe(false);
  const legacy = { ...envelope, v: 1 };
  legacy.sig = await signEnvelope(legacy, key.nostrPrivKey);
  expect(await verifyEnvelope(legacy)).toBe(false);
  expect(await verifyEnvelope({ ...legacy, fromName: "Mallory" })).toBe(false);
  expect(await verifyEnvelope({ ...legacy, proof: signed.proof })).toBe(false);
});

test("a stored legacy Outbox letter can be upgraded without changing its content", async () => {
  const alice = generateKeypair();
  const legacy = {
    v: 1,
    msgId: "queued-id",
    from: alice.nostrPubkey,
    fromName: "Alice",
    to: "b".repeat(64),
    toName: "Bob",
    subject: "Queued",
    body: "Before reload",
    sentAt: 1234,
    kind: "letter",
    sig: "",
    attempts: 2,
  };
  legacy.sig = await signEnvelope(legacy, alice.nostrPrivKey);
  const upgraded = await upgradeOutboxLetter(legacy, alice.nostrPubkey, alice.nostrPrivKey);
  expect(upgraded).toMatchObject({
    v: 2,
    msgId: legacy.msgId,
    from: legacy.from,
    to: legacy.to,
    subject: legacy.subject,
    body: legacy.body,
    sentAt: legacy.sentAt,
    attempts: legacy.attempts,
  });
  expect(upgraded.fromName).toBeUndefined();
  expect(upgraded.toName).toBeUndefined();
  expect(upgraded.kind).toBeUndefined();
  expect(upgraded.sig).not.toBe(legacy.sig);
  expect(upgraded.proof).toBeDefined();
  expect(await verifyEnvelope(upgraded)).toBe(true);
  expect(legacy.v).toBe(1);
  {
    expect(
      upgradeOutboxLetter(
        { ...upgraded, proof: undefined, kind: "forged-kind" },
        alice.nostrPubkey,
        alice.nostrPrivKey,
      ),
    ).rejects.toThrow("legacy Outbox");
    await Promise.resolve();
  }
  const edited = { ...legacy, fromName: "Impersonator", toName: "Other", kind: "forged-kind" };
  const safe = await upgradeOutboxLetter(edited, alice.nostrPubkey, alice.nostrPrivKey);
  expect(safe.fromName).toBeUndefined();
  expect(safe.toName).toBeUndefined();
  expect(safe.kind).toBeUndefined();
});
