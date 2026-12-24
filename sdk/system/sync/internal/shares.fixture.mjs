// Isolated harness for the share operations: Bun module mocks must not leak
// into other test files. Prints nothing; a failed assertion ends it with 1.
import assert from "node:assert/strict";
import { mock } from "bun:test";

const mode = process.argv[2];

/** @type {Map<string, string | null>} What there is: a file's text, or null for a folder. */
const disk = new Map([["/Home/Sync", null]]);
await mock.module("../../files.ts", () => ({
  /** @param {string} name */
  folder: (name) => (name === "sync" ? "/Home/Sync" : "/Home"),
  /** @param {string} id */
  appDataFolder: (id) => `/Home/Library/${id}`,
  appFolderIcon: () => ({}),
  remove: () => Promise.resolve(),
  moveToTrash: () => Promise.resolve(),
  /** @param {string} path */
  exists: (path) => Promise.resolve(disk.has(path)),
  /** @param {string} path */
  mkdir: (path) => Promise.resolve(void disk.set(path, disk.get(path) ?? null)),
  /** @param {string} path
   * @param {{ body: string }} record */
  write: (path, record) => Promise.resolve(void disk.set(path, record.body)),
  /** @param {string} path */
  readBlob: (path) => Promise.resolve(new Blob([disk.get(path) ?? ""])),
  /** @param {string} path */
  list: (path) =>
    Promise.resolve(
      [...disk.keys()]
        .filter((each) => each.slice(0, each.lastIndexOf("/")) === path)
        .map((each) => ({ type: "folder", name: each.slice(path.length + 1) })),
    ),
}));
await mock.module("../../files/policy.ts", () => ({ folderPolicyForPath: () => ({ sync: true }) }));
await mock.module("../../yorenet.ts", () => ({ ensureOnline: () => Promise.resolve() }));
await mock.module("./engine.ts", () => ({ reloadShare: () => Promise.resolve() }));
await mock.module("./status.ts", () => ({
  setEnabled() {},
  getSyncStatus() {},
  subscribeSyncStatus() {},
  getSnapshot() {},
  statusProp: {},
}));
await mock.module("./device-roster.ts", () => ({
  announceDeviceRoster: () => Promise.resolve(),
  getAccountDevices() {},
  requestShareFromAccountDevice() {},
}));
await mock.module("../../identity/internal/keys.ts", () => ({
  loadOrCreate: () => Promise.resolve({ signingPubkey: "aa".repeat(32) }),
  generateKeypair: () => ({ nostrPrivKey: new Uint8Array(32), nostrPubkey: "bb".repeat(32) }),
  publicKeyForPrivateKey: () => "bb".repeat(32),
}));

// Whether a folder may be shared is asked of the bound file system.
(await import("../../testing/internal/folders.ts")).bindVfsFolders();

const { createShare, joinShare } = await import("./shares.ts");
/** @param {string} secret
 * @param {string} [localRoot] */
const join = (secret, localRoot) =>
  joinShare({ secret, hostPubkey: "cc".repeat(32), ...(localRoot ? { localRoot } : {}) });

if (mode === "own-folders") {
  // Together, as two links pressed one after the other are.
  const [one, two] = await Promise.all([join("one"), join("two")]);
  assert.equal(one.localRoot, "/Home/Sync/Shared Sync");
  assert.equal(two.localRoot, "/Home/Sync/Shared Sync 2");
  assert.deepEqual([one.name, two.name], ["Shared Sync", "Shared Sync 2"]);
  // The invite joined already answers that share, wherever it is asked to go.
  assert.equal((await join("one", "/Home/Elsewhere")).id, one.id);
  assert.equal(disk.has("/Home/Elsewhere"), false);
  // Somebody's own folder is not shared by the name it happens to have.
  disk.set("/Home/Sync/Shared Sync 3", null);
  assert.equal((await join("three")).localRoot, "/Home/Sync/Shared Sync 4");
} else if (mode === "overlap") {
  await join("one", "/Home/Work/Plans");
  for (const path of [
    "/Home/Work/Plans",
    "/Home/Work/Plans/2026",
    "/Home/Work",
    "/home/work/PLANS/",
  ]) {
    const refused = { code: "EEXIST" };
    await assert.rejects(join("two", path), refused, path);
    await assert.rejects(createShare({ name: "Mine", localRoot: path }), refused, path);
  }
  assert.equal((await join("two", "/Home/Work/Plans 2")).localRoot, "/Home/Work/Plans 2");
} else throw new Error(`no mode ${String(mode)}`);
