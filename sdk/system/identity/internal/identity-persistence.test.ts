import { YoreError } from "../../../std/errors.ts";
import { fixturePromise } from "../../../std/testing/promise.ts";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindIdentityPersistence, type IdentityPersistence } from "./identity-persistence.ts";
import { getIdentity, type IdentityRecord } from "./identity-storage.ts";
import { current, generateKeypair, loadOrCreate, saveIdentityFields } from "./keys.ts";
import {
  addSharedPath,
  getIdentity as neighborIdentity,
  getIdentitySync,
  getSharedPathsSync,
  getSharingEnabledSync,
  removeSharedPath,
  setMachinesMayChange,
  setSharingEnabled,
  changeablePathsProp,
  silentPathsProp,
  tellOfStoppedShares,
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
    for (const path of ["Shared/", "/Shared", "//Pictures//"]) await addSharedPath(path);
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
    // Whoever adds to it.
    for (const path of ["Library", "/Home", "/", "/Music"]) await addSharedPath(path);
    expect(store.neighbor()?.sharedPaths).toEqual(["/Shared", "/Pictures", "/Music"]);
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
    // One whose disk cannot say is not served, and stays stored.
    expect((await neighborIdentity()).sharedPaths).toEqual(["/Shared"]);
    expect(silentPathsProp.get()).toEqual(["/away"]);
    expect(await addSharedPath("/link")).toBe("reserved");
    expect(await addSharedPath("/Music")).toBe("added");
    expect(getSharedPathsSync()).toEqual(["/Shared", "/Music"]);
    expect(store.neighbor()?.sharedPaths).toEqual(["/away", "/Shared", "/Music"]);
  } finally {
    release();
    releaseFiles();
    releaseFolders = bindVfsFolders();
  }
});

test("a hidden folder that was shared is not any more, whatever it is called, and that is said once", async () => {
  releaseFolders();
  const releaseFiles = bindVfsFolders({
    realPath: (path) => Promise.resolve(path === "/Home/keys" ? "/Home/.ssh" : path),
    mayGive: () => Promise.resolve(),
  });
  const store = records();
  store.store({
    pubkey: "",
    hostname: "Porch",
    sharedPaths: ["/.gnupg", "/keys", "/Shared"],
    sharingEnabled: true,
  });
  const told: string[] = [];
  const settled = () => new Promise((done) => setTimeout(done, 0));
  let release = bindIdentityPersistence(store.persistence);
  try {
    expect((await neighborIdentity()).sharedPaths).toEqual(["/Shared"]);
    expect(store.neighbor()?.sharedPaths).toEqual(["/Shared"]);
    expect(await addSharedPath("/keys")).toBe("hidden");
    expect(await addSharedPath("/.ssh")).toBe("hidden");
    // Nobody was there to say it: it is kept for who comes next.
    release();
    release = bindIdentityPersistence(store.persistence);
    await neighborIdentity();
    const stop = tellOfStoppedShares((path) => told.push(path));
    await settled();
    expect(told).toEqual(["/.gnupg", "/keys"]);
    stop();
    release();
    release = bindIdentityPersistence(store.persistence);
    await neighborIdentity();
    tellOfStoppedShares((path) => told.push(path))();
    await settled();
    expect(told).toHaveLength(2);
    expect(store.neighbor()).not.toHaveProperty("stopped");
  } finally {
    release();
    releaseFiles();
    releaseFolders = bindVfsFolders();
  }
});

test("a shared link that leads to a hidden folder later is not shared any more, and that is said each time", async () => {
  releaseFolders();
  let leads = "/Home/Music";
  const releaseFiles = bindVfsFolders({
    realPath: (path) => Promise.resolve(path === "/Home/link" ? leads : path),
    mayGive: () => Promise.resolve(),
  });
  const store = records();
  store.store({ ...shares(["/link", "/Shared"]), changeablePaths: ["/link"] });
  const told: string[] = [];
  const release = bindIdentityPersistence(store.persistence);
  let stop = () => {};
  const until = async (isSo: () => boolean) => {
    for (let i = 0; i < 100 && !isSo(); i++) await new Promise((done) => setTimeout(done, 10));
  };
  try {
    await neighborIdentity();
    stop = tellOfStoppedShares((path) => told.push(path), 5);
    for (const times of [1, 2]) {
      expect(getSharedPathsSync()).toContain("/link");
      expect(changeablePathsProp.get()).toEqual([]);
      await setMachinesMayChange("/link", true);
      leads = "/Home/.ssh";
      await until(() => told.length >= times && !store.neighbor()?.stopped);
      expect(told).toEqual(Array.from({ length: times }, () => "/link"));
      expect(getSharedPathsSync()).toEqual(["/Shared"]);
      expect(store.neighbor()?.sharedPaths).toEqual(["/Shared"]);
      expect(store.neighbor()?.changeablePaths).toBeUndefined();
      leads = "/Home/Music";
      expect(await addSharedPath("/link")).toBe("added");
      // Nor may machines change what is in it now, as they might before.
      expect(changeablePathsProp.get()).toEqual([]);
    }
  } finally {
    stop();
    release();
    releaseFiles();
    releaseFolders = bindVfsFolders();
  }
});

test("a folder that nobody can find is not served, and is asked for again until it can be", async () => {
  releaseFolders();
  // Neither the folder nor the home folder is there, then only the one.
  const gone = new Set(["/Home", "/Home/later"]);
  const releaseFiles = bindVfsFolders({
    realPath: (path) => Promise.resolve(gone.has(path) ? null : path),
    mayGive: () => Promise.resolve(),
  });
  const store = records();
  store.store(shares(["/later"]));
  const release = bindIdentityPersistence(store.persistence);
  try {
    expect((await neighborIdentity()).sharedPaths).toEqual([]);
    gone.delete("/Home");
    // Another that cannot be found is on the list too, and nobody is told of it.
    gone.add("/Home/Music");
    expect(await addSharedPath("/Music")).toBe("added");
    expect(getSharedPathsSync()).toEqual([]);
    expect(silentPathsProp.get()).toEqual(["/later", "/Music"]);
    expect(store.neighbor()).not.toHaveProperty("stopped");
    gone.clear();
    for (let i = 0; i < 100 && getSharedPathsSync().length < 2; i++)
      await new Promise((done) => setTimeout(done, 50));
    expect(getSharedPathsSync()).toEqual(["/later", "/Music"]);
    expect(silentPathsProp.get()).toEqual([]);
  } finally {
    release();
    releaseFiles();
    releaseFolders = bindVfsFolders();
  }
});

/** Files where the disk of /slow says only when it is let whether it may be shared. */
function slowDisk() {
  releaseFolders();
  let answer = () => {};
  const answered = new Promise<void>((done) => {
    answer = done;
  });
  const release = bindVfsFolders({
    mayGive: (path) => (path === "/Home/slow" ? answered : Promise.resolve()),
  });
  return {
    answer,
    release() {
      release();
      releaseFolders = bindVfsFolders();
    },
  };
}
const shares = (sharedPaths: string[], sharingEnabled = true): NetFsIdentity => ({
  pubkey: "",
  hostname: "Porch",
  sharedPaths,
  sharingEnabled,
});

test("a folder that is unshared while its disk is asked stays unshared", async () => {
  const disk = slowDisk();
  const store = records();
  store.store(shares(["/Shared", "/Music"]));
  const release = bindIdentityPersistence(store.persistence);
  try {
    await neighborIdentity();
    const adding = addSharedPath("/slow");
    // Neither waits for the slow one.
    await removeSharedPath("/slow");
    await removeSharedPath("/Music");
    expect(store.neighbor()?.sharedPaths).toEqual(["/Shared"]);
    disk.answer();
    expect(await adding).toBe("unshared");
    expect(store.neighbor()?.sharedPaths).toEqual(["/Shared"]);
    expect(getSharedPathsSync()).toEqual(["/Shared"]);
    // Shared again after that, it is.
    expect(await addSharedPath("/slow")).toBe("added");
    expect(store.neighbor()?.sharedPaths).toEqual(["/Shared", "/slow"]);
  } finally {
    release();
    disk.release();
  }
});

test("of two changes another process made, the older is not adopted last", async () => {
  const disk = slowDisk();
  const store = records();
  store.store(shares(["/Shared", "/Music"]));
  let changed = () => {};
  store.persistence.onIdentityChange = (listener) => {
    changed = listener;
    return () => {};
  };
  const settled = () => new Promise((done) => setTimeout(done, 0));
  const release = bindIdentityPersistence(store.persistence);
  try {
    await neighborIdentity();
    store.store(shares(["/Shared", "/slow"]));
    changed();
    await settled();
    // What it does not share any more is gone, though the new one's disk is silent.
    expect(getSharedPathsSync()).toEqual(["/Shared"]);
    store.store(shares(["/Shared"], false));
    changed();
    await settled();
    disk.answer();
    await settled();
    expect(getSharedPathsSync()).toEqual(["/Shared"]);
    expect(getSharingEnabledSync()).toBe(false);
  } finally {
    release();
    disk.release();
  }
});

test("sharing is turned off, and a folder unshared, though a shared disk never answers", async () => {
  const disk = slowDisk();
  const store = records();
  store.store(shares(["/slow", "/Music"]));
  const release = bindIdentityPersistence(store.persistence);
  try {
    // The first thing this process does with it.
    await setSharingEnabled(false);
    // (Its load wrote the computer's key into it.)
    expect(store.neighbor()).toMatchObject({
      sharedPaths: ["/slow", "/Music"],
      sharingEnabled: false,
    });
    // Nobody knows whether it may be shared, so it is not.
    expect(getSharedPathsSync()).toEqual(["/Music"]);
    expect(silentPathsProp.get()).toEqual(["/slow"]);
    await removeSharedPath("/Music");
    expect(store.neighbor()?.sharedPaths).toEqual(["/slow"]);
    disk.answer();
    await new Promise((done) => setTimeout(done, 0));
    expect(getSharedPathsSync()).toEqual(["/slow"]);
    expect(silentPathsProp.get()).toEqual([]);
  } finally {
    release();
    disk.release();
  }
});

test("machines may change a shared folder only while it is shared and ticked", async () => {
  const store = records();
  store.store(shares(["/Shared", "/Music"]));
  const release = bindIdentityPersistence(store.persistence);
  try {
    await neighborIdentity();
    expect(changeablePathsProp.get()).toEqual([]);
    await setMachinesMayChange("/Music", true);
    await setMachinesMayChange("/Pictures", true); // not shared
    expect(changeablePathsProp.get()).toEqual(["/Music"]);
    expect(store.neighbor()?.changeablePaths).toEqual(["/Music"]);
    // Shared again later, it is as at first.
    await removeSharedPath("/Music");
    expect(changeablePathsProp.get()).toEqual([]);
    await addSharedPath("/Music");
    expect(changeablePathsProp.get()).toEqual([]);
    expect(store.neighbor()?.changeablePaths).toBeUndefined();
  } finally {
    release();
  }
});

test("a change keeps what another process stored since", async () => {
  const store = records();
  store.store(shares(["/Shared", "/Music"]));
  const release = bindIdentityPersistence(store.persistence);
  try {
    await neighborIdentity();
    store.store(shares(["/Shared"], false));
    await addSharedPath("/Pictures");
    expect(store.neighbor()).toMatchObject(shares(["/Shared", "/Pictures"], false));
  } finally {
    release();
  }
});

test("a store that can changes the record in one step", async () => {
  const store = records();
  store.store(shares(["/Shared", "/Music"]));
  store.persistence.writeNeighborIdentity = () => Promise.reject(new Error("two steps"));
  store.persistence.updateNeighborIdentity = (change) =>
    fixturePromise(() => structuredClone(store.store(change(structuredClone(store.neighbor())))));
  const release = bindIdentityPersistence(store.persistence);
  try {
    await setSharingEnabled(false);
    await removeSharedPath("/Music");
    expect(store.neighbor()).toMatchObject({ sharedPaths: ["/Shared"], sharingEnabled: false });
    expect(getSharingEnabledSync()).toBe(false);
  } finally {
    release();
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
