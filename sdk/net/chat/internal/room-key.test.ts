import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { ROOM_KDF_ITERATIONS, deriveRoomSecrets, legacyRoomKey } from "./room-key.ts";
import { loadSealedRoomMeta, openRoomPayload, sealRoomPayload } from "./room-records.ts";
import { decryptWithKey } from "./protocol.ts";

test("v3 key schedule separates rooms, passwords, and public transports", async () => {
  expect(ROOM_KDF_ITERATIONS).toBe(600_000);
  const a = await deriveRoomSecrets("correct horse", "#private-foo");
  const same = await deriveRoomSecrets("correct horse", "#private-foo");
  const otherSlug = await deriveRoomSecrets("correct horse", "foo");
  const otherPassword = await deriveRoomSecrets("different", "#private-foo");
  expect(a.kv).toBe(3);
  expect(a.transportName).toBe(same.transportName);
  expect(a.signalSecret).toBe(same.signalSecret);
  expect(a.signalSecret).toHaveLength(64);
  expect(a.transportName).toMatch(/^yore-buzz-private-[0-9a-f]{32}$/);
  expect(a.transportName).not.toBe(otherSlug.transportName);
  expect(a.transportName).not.toBe(otherPassword.transportName);
  for (const slug of ["foo", "private-foo", "#private-foo"])
    expect(a.transportName).not.toBe("yore-buzz-room-" + slug);
  const envelope = await sealRoomPayload(
    { hello: "world" },
    "correct horse",
    "#private-foo",
    "chat",
  );
  expect((await openRoomPayload(envelope, "correct horse", "#private-foo", "chat")).value).toEqual({
    hello: "world",
  });
});

test("concurrent joins share one PBKDF2 derivation", async () => {
  const original = crypto.subtle.deriveBits.bind(crypto.subtle);
  let pbkdf2Calls = 0;
  const subtle = crypto.subtle as SubtleCrypto & { deriveBits: typeof original };
  const saved = subtle.deriveBits;
  subtle.deriveBits = ((algorithm: AlgorithmIdentifier, baseKey: CryptoKey, length: number) => {
    if ((algorithm as { name?: string }).name === "PBKDF2") pbkdf2Calls++;
    return original(algorithm, baseKey, length);
  }) as typeof original;
  try {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => deriveRoomSecrets("concurrent", "once")),
    );
    expect(results.every((item) => item === results[0])).toBe(true);
    expect(pbkdf2Calls).toBe(1);
  } finally {
    subtle.deriveBits = saved;
  }
});

test("v3 envelopes bind the action and reject old key versions", async () => {
  const sealed = await sealRoomPayload({ ts: 1 }, "secret", "aad", "presence");
  expect((await openRoomPayload(sealed, "secret", "aad", "rmeta")).reason).toBe("unseal");
  expect((await openRoomPayload({ ...sealed, v: 1 }, "secret", "aad", "presence")).reason).toBe(
    "key-version",
  );
});

test("legacy sealed metadata migrates once and corrupt metadata stays unreadable", async () => {
  const meta = {
    rv: 2 as const,
    founderRecord: null,
    opsRecord: null,
    topicRecord: null,
    mutedPubkeys: [],
    kickTsByTarget: {},
  };
  const key = await legacyRoomKey("migration", "old-room");
  const iv = new Uint8Array(12);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(JSON.stringify(meta)),
  );
  const old = {
    v: 1 as const,
    iv: "00".repeat(12),
    ciphertext: Buffer.from(ciphertext).toString("hex"),
  };
  expect(old.ciphertext).toBe(
    "a812ae724401dcf173bf80991a123a1b69f9c2d38615463ceec3db80d98d9a86231d54ab9de8aef15c022d8f3827ed38c7a44ec396ffe4c777743928c1c3caa56d44fb86f45d202ef44c464b66e51c7e18d8acd68b442f0a42e338dd51e37582330144e3e3b27d82ef97f5c8337e2c676ea66afbc0310d",
  );
  expect(await decryptWithKey(old, key)).toEqual(meta);
  let stored: { rv: 2; kv?: number; sealed: unknown } = { rv: 2, sealed: old };
  const write = (sealed: unknown) => {
    return fixturePromise(() => {
      stored = { rv: 2, kv: 3, sealed };
    });
  };
  expect((await loadSealedRoomMeta(stored, "migration", "old-room", write)).migrated).toBe(true);
  expect(stored.kv).toBe(3);
  expect((await loadSealedRoomMeta(stored, "migration", "old-room", write)).meta).toEqual(meta);
  expect(
    (
      await loadSealedRoomMeta(
        { rv: 2, sealed: { ...old, ciphertext: "00" } },
        "migration",
        "old-room",
        write,
      )
    ).meta,
  ).toBeNull();
});
