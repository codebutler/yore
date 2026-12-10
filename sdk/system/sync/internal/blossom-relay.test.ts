import { describe, expect, test } from "bun:test";
import {
  createMemoryBlobRelayAdapter,
  decryptShareBlob,
  decryptShareManifest,
  encryptShareBlob,
  encryptShareManifest,
  type RelayManifestSnapshot,
} from "./blossom-relay.ts";
import { sha256Hex } from "./hash.ts";
import { MAX_FILE_BYTES, PROTOCOL_VERSION } from "./protocol.ts";

async function expectRejects(promise: Promise<unknown>, pattern?: RegExp): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeDefined();
  if (pattern) {
    const msg = caught instanceof Error ? caught.message : String(caught);
    expect(msg).toMatch(pattern);
  }
}

describe("Blossom offline blob relay encryption & mock adapter", () => {
  const secret = "super-secret-share-capability-key";
  const roomId = "room-abc-123";

  test("encryptShareBlob / decryptShareBlob round-trips with random IVs", async () => {
    const plain = new TextEncoder().encode("confidential folder sync document");
    const plainHash = await sha256Hex(plain);

    const c1 = await encryptShareBlob(secret, roomId, plainHash, plain);
    const c2 = await encryptShareBlob(secret, roomId, plainHash, plain);
    expect(c1).not.toEqual(c2); // random IV per encryption
    expect(c1.byteLength).toBeGreaterThan(plain.byteLength);

    const d1 = await decryptShareBlob(secret, roomId, plainHash, c1);
    const d2 = await decryptShareBlob(secret, roomId, plainHash, c2);
    expect(d1).toEqual(plain);
    expect(d2).toEqual(plain);
  });

  test("decryptShareBlob rejects wrong secret, wrong AAD, tampered bytes, or bad header", async () => {
    const plain = new TextEncoder().encode("hello blossom");
    const plainHash = await sha256Hex(plain);
    const cipher = await encryptShareBlob(secret, roomId, plainHash, plain);

    await expectRejects(decryptShareBlob("wrong-secret", roomId, plainHash, cipher));
    await expectRejects(decryptShareBlob(secret, "other-room", plainHash, cipher));
    await expectRejects(decryptShareBlob(secret, roomId, "0".repeat(64), cipher));

    const tampered = new Uint8Array(cipher);
    tampered[tampered.length - 1] ^= 0xff;
    await expectRejects(decryptShareBlob(secret, roomId, plainHash, tampered));

    const badMagic = new Uint8Array(cipher);
    badMagic[0] = 0x00;
    await expectRejects(decryptShareBlob(secret, roomId, plainHash, badMagic), /header/);
    await expectRejects(decryptShareBlob(secret, roomId, plainHash, new Uint8Array(8)), /short/);
  });

  test("encryptShareBlob enforces MAX_FILE_BYTES", async () => {
    const oversized = new Uint8Array(MAX_FILE_BYTES + 1);
    await expectRejects(encryptShareBlob(secret, roomId, "h", oversized), /maximum/);
  });

  test("encryptShareManifest / decryptShareManifest round-trip and reject wrong secret", async () => {
    const snapshot: RelayManifestSnapshot = {
      v: PROTOCOL_VERSION,
      shareId: roomId,
      pubkey: "a".repeat(64),
      deviceId: "dev-1",
      hostname: "Studio",
      entries: [
        {
          path: "notes.txt",
          type: "file",
          size: 5,
          mtime: 1234,
          hash: "b".repeat(64),
          peer: "a".repeat(64),
          seq: 1,
          blobRef: { url: "https://mock.blossom.local/ccc", cipherHash: "c".repeat(64), size: 33 },
        },
      ],
      vectorClock: { ["a".repeat(64)]: 1 },
      ts: 1234,
      sig: "d".repeat(128),
    };
    const enc = await encryptShareManifest(secret, roomId, snapshot);
    const dec = await decryptShareManifest(secret, roomId, enc);
    expect(dec).toEqual(snapshot);
    await expectRejects(decryptShareManifest("wrong", roomId, enc));
  });

  test("memory Blossom adapter uploads, downloads, verifies ciphertext hash, and relays manifests", async () => {
    const relay = createMemoryBlobRelayAdapter("https://blossom.test");
    const plain = new TextEncoder().encode("offline payload");
    const plainHash = await sha256Hex(plain);
    const cipher = await encryptShareBlob(secret, roomId, plainHash, plain);

    const ref = await relay.uploadBlob(cipher, { shareId: "local-1", roomId });
    expect(ref.url).toBe(`https://blossom.test/${ref.cipherHash}`);
    expect(ref.size).toBe(cipher.byteLength);

    const downloaded = await relay.downloadBlob(ref);
    expect(await decryptShareBlob(secret, roomId, plainHash, downloaded)).toEqual(plain);

    // Tampering with stored ciphertext on the mock server triggers hash mismatch.
    const stored = relay.blobs.get(ref.cipherHash);
    if (!stored) throw new Error("expected stored ciphertext");
    stored[0] ^= 0x01;
    await expectRejects(relay.downloadBlob(ref), /hash mismatch/);

    await expectRejects(
      relay.downloadBlob({ url: "https://blossom.test/missing", cipherHash: "missing", size: 1 }),
      /404/,
    );

    await relay.publishManifest?.(roomId, new Uint8Array([1, 2, 3]));
    const fetched = await relay.fetchManifests?.(roomId);
    expect(fetched).toEqual([new Uint8Array([1, 2, 3])]);
  });
});
