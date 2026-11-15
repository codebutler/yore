import { fixturePromise } from "../../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { bindIdentityPersistence, type IdentityPersistence } from "./identity-persistence.ts";
import { getIdentity, type IdentityRecord } from "./identity-storage.ts";
import { current, generateKeypair, loadOrCreate, saveIdentityFields } from "./keys.ts";
import {
  getIdentity as neighborIdentity,
  getIdentitySync,
  setSharedPaths,
  type NetFsIdentity,
} from "../../neighbors/identity.ts";

function records(initial: IdentityRecord | null = null) {
  let identity = structuredClone(initial);
  let neighbor: NetFsIdentity | null = null;
  let writes = 0;
  const persistence: IdentityPersistence = {
    getIdentity: () => fixturePromise(() => structuredClone(identity)),
    setIdentity: (record) => {
      return fixturePromise(() => {
        identity = structuredClone(record);
        writes++;
      });
    },
    readNeighborIdentity: () => fixturePromise(() => structuredClone(neighbor)),
    writeNeighborIdentity: (record) => {
      return fixturePromise(() => {
        neighbor = structuredClone(record);
      });
    },
  };
  return { persistence, identity: () => identity, neighbor: () => neighbor, writes: () => writes };
}

test("the original identity creation, metadata and neighbor policy use one bound record store", async () => {
  const store = records();
  const release = bindIdentityPersistence(store.persistence);
  try {
    const [first, second] = await Promise.all([loadOrCreate(), loadOrCreate()]);
    expect(first).toBe(second);
    expect(store.writes()).toBe(1);
    expect(store.identity()?.nostrPrivKey).toBeInstanceOf(Uint8Array);
    expect(store.identity()?.nostrPrivKey.byteLength).toBe(32);
    await saveIdentityFields({ screenName: "Shared desktop", profile: "Same identity policy" });
    expect(store.identity()?.screenName).toBe("Shared desktop");
    const neighbor = await neighborIdentity();
    expect(neighbor.pubkey).toBe(first.nostrPubkey);
    expect(neighbor.sharingEnabled).toBe(true);
    expect(await setSharedPaths(["Shared/", "/Shared", "//Pictures//"])).toEqual([
      "/Shared",
      "/Pictures",
    ]);
    expect(store.neighbor()?.sharedPaths).toEqual(["/Shared", "/Pictures"]);
  } finally {
    release();
  }
  expect(current()).toBeNull();
  expect(getIdentitySync()).toBeNull();
});

test("record validation and exact binding disposal preserve a replacement lifetime", async () => {
  const invalid = records({
    ...generateKeypair(),
    nostrPrivKey: new Uint8Array(31),
    screenName: null,
  });
  const release = bindIdentityPersistence(invalid.persistence);
  try {
    expect(await getIdentity()).toBeNull();
    expect(() => bindIdentityPersistence(invalid.persistence)).toThrow("already initialized");
    release();
    const replacement = records({ ...generateKeypair(), screenName: "Replacement" });
    const releaseReplacement = bindIdentityPersistence(replacement.persistence);
    try {
      release();
      expect((await loadOrCreate()).screenName).toBe("Replacement");
    } finally {
      releaseReplacement();
    }
  } finally {
    release();
  }
});

test("a retired pending load cannot seed or cache another desktop's identity", async () => {
  const old = records();
  let resolve!: (value: IdentityRecord | null) => void;
  old.persistence.getIdentity = () =>
    new Promise((done) => {
      resolve = done;
    });
  const releaseOld = bindIdentityPersistence(old.persistence);
  const pending = loadOrCreate();
  releaseOld();
  const replacement = records({ ...generateKeypair(), screenName: "Current" });
  const releaseReplacement = bindIdentityPersistence(replacement.persistence);
  try {
    resolve(null);
    {
      expect(pending).rejects.toThrow("lifetime ended");
      await Promise.resolve();
    }
    expect(old.writes()).toBe(0);
    expect(replacement.writes()).toBe(0);
    expect((await loadOrCreate()).screenName).toBe("Current");
  } finally {
    releaseReplacement();
  }
});
