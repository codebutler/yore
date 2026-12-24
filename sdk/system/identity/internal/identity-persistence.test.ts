import { YoreError } from "../../../std/errors.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindIdentityPersistence, type IdentityPersistence } from "./identity-persistence.ts";
import { getIdentity, type IdentityRecord } from "./identity-storage.ts";
import { current, generateKeypair, loadOrCreate, saveIdentityFields } from "./keys.ts";
import {
  getIdentity as neighborIdentity,
  getIdentitySync,
  setSharedPaths,
  type NetFsIdentity,
} from "../../neighbors/identity.ts";
import { bindVfsFolders } from "../../testing/internal/folders.ts";

// The neighbors record asks where the folders that may never be shared are.
let releaseFolders = () => {};
beforeAll(() => {
  releaseFolders = bindVfsFolders();
});
afterAll(() => {
  releaseFolders();
});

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
  return {
    persistence,
    identity: () => identity,
    neighbor: () => neighbor,
    /** The stored neighbors record as another version left it. */
    store: (record: NetFsIdentity) => (neighbor = structuredClone(record)),
    writes: () => writes,
  };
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

test("a stored share list loads in the one form neighbors are served, without what may never be shared", async () => {
  const store = records();
  store.store({
    pubkey: "",
    hostname: "Porch",
    sharedPaths: ["/Shared", "/Home/Pictures", "/Library", "//Library/cards", "/Music/../Library"],
    sharingEnabled: true,
  });
  const release = bindIdentityPersistence(store.persistence);
  try {
    expect((await neighborIdentity()).sharedPaths).toEqual(["/Shared", "/Pictures"]);
    expect(store.neighbor()?.sharedPaths).toEqual(["/Shared", "/Pictures"]);
    // Whoever writes the list, an app worker's call included.
    expect(await setSharedPaths(["Library", "/Home", "/", "/Music"])).toEqual(["/Music"]);
  } finally {
    release();
  }
});

test("a folder that really is Yore's own leaves the shared list, whoever put it there", async () => {
  releaseFolders();
  const answers: Record<string, Error> = {
    "/Home/link": new YoreError("EACCES: Yore's own, and not open to programs", "EACCES"),
    "/Home/away": new Error("EIO"),
  };
  const releaseFiles = bindVfsFolders({
    mayGive(path) {
      const error = answers[path];
      return error ? Promise.reject(error) : Promise.resolve();
    },
  });
  const store = records();
  store.store({
    pubkey: "",
    hostname: "Porch",
    sharedPaths: ["/link", "/away", "/Shared"],
    sharingEnabled: true,
  });
  const release = bindIdentityPersistence(store.persistence);
  try {
    // One whose disk does not answer stays on it.
    expect((await neighborIdentity()).sharedPaths).toEqual(["/away", "/Shared"]);
    expect(await setSharedPaths(["/link", "/Music"])).toEqual(["/Music"]);
  } finally {
    release();
    releaseFiles();
    releaseFolders = bindVfsFolders();
  }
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

test("a first launch holds the keypair another app stored at the same moment", async () => {
  // The other app's keypair lands between this one's read and its write, and
  // the shared store keeps the first keypair it stored.
  const winner = { ...generateKeypair(), screenName: "First app" };
  const stored = records(winner);
  const store = records();
  let reads = 0;
  store.persistence.getIdentity = () =>
    reads++ === 0 ? fixturePromise(() => null) : stored.persistence.getIdentity();
  store.persistence.setIdentity = () => fixturePromise(() => undefined);
  const release = bindIdentityPersistence(store.persistence);
  try {
    const identity = await loadOrCreate();
    expect(identity.nostrPubkey).toBe(winner.nostrPubkey);
    expect(identity.screenName).toBe("First app");
  } finally {
    release();
  }
});
