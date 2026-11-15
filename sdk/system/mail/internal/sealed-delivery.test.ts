import { expect, test } from "bun:test";
import { generateKeypair, signBytes, verifyBytes } from "../../identity/internal/keys.ts";
import { sign } from "../../identity.ts";
import type { Program } from "../../program/internal/program.ts";
import { hexToBytes, bytesToHex } from "../../../std/hex.ts";
import { openSealed, sealFor } from "../../identity/internal/sealed-box.ts";
import {
  LETTER_LABEL,
  ackReference,
  ackTranscript,
  buildAck,
  checkAck,
  createMailProof,
  inboxDisposition,
  openLetter,
  sealLetter,
  signEnvelope,
  upgradeOutboxLetter,
  wireLetter,
  type SignedAck,
  type SignedMailEnvelope,
} from "./protocol.ts";
import { inboxLetterKey } from "./mail-model.ts";

async function letter() {
  const alice = generateKeypair();
  const bob = generateKeypair();
  const inner: SignedMailEnvelope = {
    v: 2,
    msgId: "test-id",
    from: alice.nostrPubkey,
    fromName: "Alice",
    to: bob.nostrPubkey,
    toName: "Bob",
    subject: "Hello",
    body: "A secret",
    sentAt: 1000,
    kind: "letter",
    sig: "",
    attempts: 3,
    lastAttemptAt: 1234,
    readAt: 4567,
    receivedAt: 9876,
    extra: "transport field",
  };
  inner.sig = await signEnvelope(inner, alice.nostrPrivKey);
  inner.proof = await createMailProof(inner, alice.nostrPrivKey);
  return { alice, bob, inner };
}

function opener(priv: Uint8Array) {
  return (box: { epk: string; iv: string; ct: string }, to: string) =>
    openSealed(priv, box, LETTER_LABEL, [3, to]);
}

test("only allow-listed letter fields travel; Bob opens and verifies the proof", async () => {
  const { bob, inner } = await letter();
  const expected = wireLetter(inner);
  for (const field of ["attempts", "lastAttemptAt", "readAt", "receivedAt", "extra"])
    expect(field in expected).toBe(false);
  const outer = await sealLetter(inner);
  expect(Object.keys(outer).sort()).toEqual(["ct", "epk", "iv", "to", "v"]);
  expect(await openLetter(outer, opener(bob.nostrPrivKey), bob.nostrPubkey)).toEqual({
    inner: expected,
    bytes: new TextEncoder().encode(JSON.stringify(expected)).length,
  });
});

test("wrong recipient, plaintext, and recipient mismatch are rejected", async () => {
  const { bob, inner } = await letter();
  const carol = generateKeypair();
  const outer = await sealLetter(inner);
  expect(await openLetter(outer, opener(carol.nostrPrivKey), carol.nostrPubkey)).toEqual({
    reject: "not for me",
  });
  const openFailure = await openLetter(outer, opener(carol.nostrPrivKey), bob.nostrPubkey);
  expect(openFailure).toMatchObject({ reject: "open failed" });
  if (openFailure.reject !== "open failed") throw new Error("Expected a rejected sealed letter");
  expect(openFailure.detail).toContain("OperationError");
  expect(
    await openLetter({ ...outer, ct: outer.ct + "=" }, opener(bob.nostrPrivKey), bob.nostrPubkey),
  ).toEqual({ reject: "malformed" });
  expect(await openLetter(wireLetter(inner), opener(bob.nostrPrivKey), bob.nostrPubkey)).toEqual({
    reject: "unsealed letter refused",
  });
  const mismatched = { ...inner, to: carol.nostrPubkey };
  const mismatchBox = await sealFor(
    bob.nostrPubkey,
    new TextEncoder().encode(JSON.stringify(wireLetter(mismatched))),
    LETTER_LABEL,
    [3, bob.nostrPubkey],
  );
  expect(
    await openLetter(
      { v: 3, to: bob.nostrPubkey, ...mismatchBox },
      opener(bob.nostrPrivKey),
      bob.nostrPubkey,
    ),
  ).toEqual({ reject: "inner/outer recipient mismatch" });
  const forwarded = await sealFor(
    carol.nostrPubkey,
    new TextEncoder().encode(JSON.stringify(wireLetter(inner))),
    LETTER_LABEL,
    [3, carol.nostrPubkey],
  );
  expect(
    await openLetter(
      { v: 3, to: carol.nostrPubkey, ...forwarded },
      opener(carol.nostrPrivKey),
      carol.nostrPubkey,
    ),
  ).toEqual({ reject: "inner/outer recipient mismatch" });
});

test("a forged sender signature cannot pass after opening", async () => {
  const { bob, inner } = await letter();
  const mallory = generateKeypair();
  const forged = { ...inner, sig: await signEnvelope(inner, mallory.nostrPrivKey) };
  const box = await sealFor(
    bob.nostrPubkey,
    new TextEncoder().encode(JSON.stringify(wireLetter(forged))),
    LETTER_LABEL,
    [3, bob.nostrPubkey],
  );
  expect(
    await openLetter(
      { v: 3, to: bob.nostrPubkey, ...box },
      opener(bob.nostrPrivKey),
      bob.nostrPubkey,
    ),
  ).toEqual({ reject: "bad signature" });
});

test("sealed legacy and proofless inner letters are refused before storage or ack", async () => {
  const { alice, bob, inner } = await letter();
  const legacy = { ...inner, v: 1, proof: undefined };
  legacy.sig = await signEnvelope(legacy, alice.nostrPrivKey);
  const sealInner = async (value: typeof inner) => ({
    v: 3 as const,
    to: bob.nostrPubkey,
    ...(await sealFor(
      bob.nostrPubkey,
      new TextEncoder().encode(JSON.stringify(wireLetter(value))),
      LETTER_LABEL,
      [3, bob.nostrPubkey],
    )),
  });
  expect(
    await openLetter(await sealInner(legacy), opener(bob.nostrPrivKey), bob.nostrPubkey),
  ).toEqual({
    reject: "legacy inner letter",
  });
  expect(
    await openLetter(
      await sealInner({ ...inner, proof: undefined }),
      opener(bob.nostrPrivKey),
      bob.nostrPubkey,
    ),
  ).toEqual({ reject: "proof required" });
});

test("only Bob can acknowledge the exact pending letter from its target peer", async () => {
  const { alice, bob, inner } = await letter();
  const mallory = generateKeypair();
  const pending = { target: "peer-b", to: bob.nostrPubkey, letterSig: inner.sig };
  const verify = (pub: string, ack: SignedAck) =>
    verifyBytes(pub, ackTranscript(ack), hexToBytes(ack.sig));
  const valid = await buildAck(inner, (bytes) => signBytes(bob.nostrPrivKey, bytes), 2000);
  expect(valid.letterRef).toBe(await ackReference(inner.sig));
  expect(valid.letterRef).not.toContain(inner.sig);
  expect(await checkAck(valid, "peer-b", pending, alice.nostrPubkey, verify)).toBe("ok");
  const forged = await buildAck(inner, (bytes) => signBytes(mallory.nostrPrivKey, bytes), 2000);
  expect(await checkAck(forged, "peer-b", pending, alice.nostrPubkey, verify)).toBe(
    "bad ack signature",
  );
  expect(await checkAck(valid, "peer-c", pending, alice.nostrPubkey, verify)).toBe(
    "ack from another peer",
  );
  expect(await checkAck(valid, "peer-b", undefined, alice.nostrPubkey, verify)).toBe(
    "no pending letter",
  );
  expect(
    await checkAck(
      { ...valid, to: mallory.nostrPubkey },
      "peer-b",
      pending,
      alice.nostrPubkey,
      verify,
    ),
  ).toBe("ack does not match letter");
  expect(
    await checkAck(
      { ...valid, letterRef: "b".repeat(64) },
      "peer-b",
      pending,
      alice.nostrPubkey,
      verify,
    ),
  ).toBe("ack does not match letter");
  const unprefixed = new TextEncoder().encode(
    JSON.stringify([
      "yore-mail-ack-v2",
      2,
      valid.msgId,
      valid.from,
      valid.to,
      valid.letterRef,
      valid.ackedAt,
    ]),
  );
  const programSig = bytesToHex(await signBytes(bob.nostrPrivKey, unprefixed));
  expect(
    await checkAck({ ...valid, sig: programSig }, "peer-b", pending, alice.nostrPubkey, verify),
  ).toBe("bad ack signature");
  {
    expect(sign(ackTranscript(valid), { program: {} as Program })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    await Promise.resolve();
  }
  expect(await verifyBytes(bob.nostrPubkey, ackTranscript(valid), hexToBytes(valid.sig))).toBe(
    true,
  );
});

test("a duplicate gets another ack only for the same signed content", async () => {
  const { inner } = await letter();
  expect(await inboxDisposition(undefined, inner)).toBe("store");
  expect(await inboxDisposition(inner, inner)).toBe("reack");
  expect(await inboxDisposition({ ...inner, sig: "other" }, inner)).toBe("collision");
});

test("an upgraded retry reacks the already stored legacy copy", async () => {
  const { alice, inner } = await letter();
  const legacy = { ...inner, v: 1, proof: undefined };
  legacy.sig = await signEnvelope(legacy, alice.nostrPrivKey);
  const upgraded = await upgradeOutboxLetter(legacy, alice.nostrPubkey, alice.nostrPrivKey);
  expect(await inboxDisposition(legacy, upgraded)).toBe("reack");
  expect(await inboxDisposition({ ...legacy, body: "changed" }, upgraded)).toBe("collision");
  expect(await inboxDisposition({ ...legacy, sig: "0".repeat(128) }, upgraded)).toBe("collision");
});

test("Inbox deduplication scopes a program-chosen message id to its sender", async () => {
  const alice = "a".repeat(64);
  const mallory = "b".repeat(64);
  const msgId = "calendar-event-7";
  const incoming = { v: 2, from: alice, to: mallory, msgId, sig: "alice-sig" };
  const inbox = new Map([[inboxLetterKey(mallory, msgId), { sig: "mallory-sig" }]]);
  expect(await inboxDisposition(inbox.get(inboxLetterKey(alice, msgId)), incoming)).toBe("store");
  inbox.set(inboxLetterKey(alice, msgId), incoming);
  expect(await inboxDisposition(inbox.get(inboxLetterKey(alice, msgId)), incoming)).toBe("reack");
  expect(
    await inboxDisposition(inbox.get(inboxLetterKey(alice, msgId)), {
      ...incoming,
      sig: "changed-sig",
    }),
  ).toBe("collision");
});
