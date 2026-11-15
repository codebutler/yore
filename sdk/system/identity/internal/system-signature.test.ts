import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { bindIdentityPersistence, type IdentityPersistence } from "./identity-persistence.ts";
import { generateKeypair, loadOrCreate, signBytes } from "./keys.ts";
import { isSystemSigningMessage } from "./signing-domain.ts";
import { signSystem, systemTranscript, verifySystem } from "./system-signature.ts";
import { bytesToHex } from "../../../std/hex.ts";
import { sign } from "../../identity.ts";
import type { Program } from "../../program/internal/program.ts";

const tag = "yore-test-v1";
const fields = ["a", 1, true] as const;

test("system transcript has canonical prefixed bytes and rejects malformed fields", () => {
  const transcript = systemTranscript(tag, fields);
  expect(transcript).toEqual(new TextEncoder().encode('yore-system:["yore-test-v1","a",1,true]'));
  expect(bytesToHex(transcript)).toBe(
    "796f72652d73797374656d3a5b22796f72652d746573742d7631222c2261222c312c747275655d",
  );
  expect(isSystemSigningMessage(transcript)).toBe(true);
  for (const invalid of ["shell-offer", "yore-x", "yore-x-v0", "Yore-x-v1"])
    expect(() => systemTranscript(invalid as typeof tag, fields)).toThrow();
  for (const invalid of [NaN, Infinity, -Infinity, null, {}, []])
    expect(() => systemTranscript(tag, [invalid as number])).toThrow();
});

test("program signing refuses system transcripts before requesting a grant", async () => {
  {
    expect(sign(systemTranscript(tag, fields), { program: {} as Program })).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    await Promise.resolve();
  }
});

test("only the loaded identity signs and malformed or modified proofs fail", async () => {
  const key = generateKeypair();
  const other = generateKeypair();
  let record = { ...key, screenName: null, profile: "", prefs: {}, createdTs: Date.now() };
  const persistence: IdentityPersistence = {
    getIdentity: () => fixturePromise(() => structuredClone(record)),
    setIdentity: (next) => {
      return fixturePromise(() => {
        record = structuredClone(next);
      });
    },
    readNeighborIdentity: () => fixturePromise(() => null),
    writeNeighborIdentity: async () => {},
  };
  const release = bindIdentityPersistence(persistence);
  try {
    await loadOrCreate();
    {
      expect(signSystem(other.nostrPubkey, tag, fields)).rejects.toThrow("identity changed");
      await Promise.resolve();
    }
    const sig = await signSystem(key.nostrPubkey, tag, fields);
    expect(await verifySystem(key.nostrPubkey, tag, fields, sig)).toBe(true);
    expect(await verifySystem(other.nostrPubkey, tag, fields, sig)).toBe(false);
    expect(await verifySystem(key.nostrPubkey, "yore-other-v1", fields, sig)).toBe(false);
    expect(await verifySystem(key.nostrPubkey, tag, ["b", 1, true], sig)).toBe(false);
    expect(await verifySystem("not a key", tag, fields, sig)).toBe(false);
    expect(await verifySystem(key.nostrPubkey, tag, fields, "bad")).toBe(false);
    const raw = bytesToHex(
      await signBytes(key.nostrPrivKey, new TextEncoder().encode(JSON.stringify([tag, ...fields]))),
    );
    expect(await verifySystem(key.nostrPubkey, tag, fields, raw)).toBe(false);
  } finally {
    release();
  }
});
