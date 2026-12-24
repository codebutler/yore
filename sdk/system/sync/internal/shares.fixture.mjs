// Isolated harness for the share operations: Bun module mocks must not leak
// into other test files. Prints nothing; a failed assertion ends it with 1.
import assert from "node:assert/strict";
import { mock } from "bun:test";
import { bindFileSystem } from "../../files/internal/files-binding.ts";

/** @import { FileSystemHost } from "../../files/internal/files-binding.ts" */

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
await mock.module("../../yorenet.ts", () => ({
  ensureOnline: () => Promise.resolve(),
  getState: () => "online",
}));
/** @type {Map<string, string>} The shares being synced, and where. */
const syncing = new Map();
await mock.module("./engine.ts", () => ({
  /** @param {string} id */
  async reloadShare(id) {
    const { loadShare } = await import("./store.ts");
    const share = await loadShare(id);
    if (share) syncing.set(id, share.localRoot);
  },
  refreshPublishedShares: () => Promise.resolve(),
  // What it noted last is stored as it ends.
  /** @param {string} id */
  async stopSession(id) {
    const { loadShare, saveShare } = await import("./store.ts");
    const share = await loadShare(id);
    if (syncing.delete(id) && share) await saveShare({ ...share, localSeq: 7 });
  },
}));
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

// What asks for the files bound (whether a folder may be given away)
// gets these.
bindFileSystem(
  /** @type {FileSystemHost} */ (/** @type {unknown} */ (await import("../../files.ts"))),
);

const { createShare, joinShare, listShares, moveShare } = await import("./shares.ts");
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
} else if (mode === "move") {
  const one = await join("one", "/Home/Work/Plans");
  const two = await join("two", "/Home/Work/Notes");
  const places = async () =>
    Object.fromEntries((await listShares()).map(({ id, localRoot }) => [id, localRoot]));
  await moveShare(one.id, "/Home/Old/Plans");
  const moved = { [one.id]: "/Home/Old/Plans", [two.id]: "/Home/Work/Notes" };
  assert.deepEqual(await places(), moved);
  assert.deepEqual(Object.fromEntries(syncing), moved);
  assert.equal((await listShares()).find(({ id }) => id === one.id)?.localSeq, 7);
  for (const path of ["/Home/Work/Notes", "/Home/Work/Notes/Plans", "/Home/Work"])
    await assert.rejects(moveShare(one.id, path), { code: "EEXIST" }, path);
  // Refused, it goes on where it was.
  assert.deepEqual(await places(), moved);
  assert.deepEqual(Object.fromEntries(syncing), moved);
  // Its own folder is no other share's: it may go into it.
  await moveShare(one.id, "/Home/Old/Plans/2026");
  assert.equal(syncing.get(one.id), "/Home/Old/Plans/2026");
} else throw new Error(`no mode ${String(mode)}`);
