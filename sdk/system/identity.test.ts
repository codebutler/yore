import { fixturePromise } from "../std/testing/promise.ts";
import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { verifyEvent } from "../../vendor/nostr-tools/nostr-tools.mjs";
import { verify as verifyChat } from "../net/chat/internal/protocol.ts";
import { hexToBytes } from "../std/hex.ts";
import { bindIdentityPersistence } from "./identity/internal/identity-persistence.ts";
import { generateKeypair } from "./identity/internal/keys.ts";
import { sign, verify } from "./identity.ts";
import { createMailProof, verifyEnvelope } from "./mail/internal/protocol.ts";
import { makeProgram } from "./program/internal/program.ts";
import { verifyPayload as verifySync } from "./sync/internal/sign.ts";
import { canonicalBytes } from "./identity/internal/canonical.ts";

const enc = new TextEncoder();
const program = makeProgram({ title: "Forge", path: "/Home/Scripts", end() {} });
const otherProgram = makeProgram({ title: "Reader", path: "/Home/Scripts", end() {} });

test("a program's signature cannot pass system and Nostr verifiers", async () => {
  const keys = generateKeypair();
  const release = bindIdentityPersistence({
    getIdentity: () =>
      fixturePromise(() => ({
        ...keys,
        screenName: "Ada",
        prefs: { scriptAppPermissions: { "sign:/Home/Scripts/Forge": "always" } },
      })),
    setIdentity: async () => {},
    readNeighborIdentity: () => fixturePromise(() => null),
    writeNeighborIdentity: async () => {},
  });
  const programSign = (bytes: Uint8Array) => sign(bytes, { program });
  try {
    const message = enc.encode("hello");
    const signature = await programSign(message);
    expect(await verify(keys.nostrPubkey, message, signature, { program })).toBe(true);
    expect(await verify(keys.nostrPubkey, message, signature, { program: otherProgram })).toBe(
      true,
    );
    expect(await verify(keys.nostrPubkey, message, signature)).toBe(false);
    const desktopSignature = await sign(message);
    expect(await verify(keys.nostrPubkey, message, desktopSignature)).toBe(true);
    expect(await verify(keys.nostrPubkey, message, desktopSignature, { program })).toBe(false);

    const event = {
      pubkey: keys.nostrPubkey,
      created_at: 1,
      kind: 22242,
      tags: [] as string[][],
      content: "credential",
    };
    const id = createHash("sha256")
      .update(
        JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]),
      )
      .digest("hex");
    expect(verifyEvent({ ...event, id, sig: await sign(hexToBytes(id)) })).toBe(true);
    expect(verifyEvent({ ...event, id, sig: await programSign(hexToBytes(id)) })).toBe(false);

    const letter = {
      v: 2,
      msgId: "letter-1",
      from: keys.nostrPubkey,
      to: "a".repeat(64),
      subject: "Hello",
      body: "Forged",
      sentAt: 1,
    };
    const letterBytes = canonicalBytes(letter);
    const proof = await createMailProof(letter, keys.nostrPrivKey);
    expect(await verifyEnvelope({ ...letter, sig: await sign(letterBytes), proof })).toBe(true);
    expect(await verifyEnvelope({ ...letter, sig: await programSign(letterBytes), proof })).toBe(
      false,
    );

    const chat = { msgId: "chat-1", body: { text: "Forged" }, ts: 1 };
    const chatBytes = canonicalBytes(chat);
    expect(await verifyChat(chat, await sign(chatBytes), keys.nostrPubkey)).toBe(true);
    expect(await verifyChat(chat, await programSign(chatBytes), keys.nostrPubkey)).toBe(false);

    const sync = { pubkey: keys.nostrPubkey, type: "chg", seq: 1 };
    const syncBytes = canonicalBytes(sync);
    expect(await verifySync({ ...sync, sig: await sign(syncBytes) })).toBe(true);
    expect(await verifySync({ ...sync, sig: await programSign(syncBytes) })).toBe(false);
  } finally {
    release();
  }
});
