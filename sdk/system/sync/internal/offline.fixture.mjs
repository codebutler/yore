// Shares made and joined while this computer is not on YoreNet: the real share
// operations, engine, store and service over a real folder, in a process of
// its own, since Bun's module mocks must not leak into other test files. A
// failed assertion ends it with 1.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "bun:test";
import { bunExchange, bunRenameNew } from "../../../platform/native/real-file-rename.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { createWorkContext } from "../../../platform/native/work-context.ts";
import { property } from "../../bus.ts";
import { bindFileSystem } from "../../files/internal/files-binding.ts";
import { createRealFileSystem } from "../../files/internal/real-file-system.ts";
import { bindCallingContext } from "../../program/internal/calling.ts";
import { notOnline } from "../../yorenet/internal/not-online.ts";

const mode = process.argv[2];
const home = mkdtempSync(join(tmpdir(), "yore-offline-"));
process.on("exit", () => {
  rmSync(home, { recursive: true, force: true });
});

/** Whether the disk has no room for the record of a share. */
let isFull = false;
/** What another program writes at the moment in which that shows. @type {string | null} */
let written = null;
const disk = bunRealFileOperations(() => Promise.resolve(null), {
  renameNew: bunRenameNew(),
  exchange: bunExchange(),
});
const files = createRealFileSystem({
  ops: {
    ...disk,
    homeDirectory: () => home,
    write: (path, ...rest) => {
      if (isFull && path.includes("share.json")) {
        if (written) writeFileSync(written, "theirs");
        return Promise.reject(Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }));
      }
      return disk.write(path, ...rest);
    },
  },
  appDataRoot: join(home, "data"),
  closed: { yore: [] },
});
bindCallingContext(createWorkContext());
const syncFolder = join(home, "Sync");
bindFileSystem({
  ...files,
  folder: (which) => (which === "sync" ? syncFolder : files.folder(which)),
});

const me = { signingPubkey: "aa".repeat(32), signingPrivateKey: new Uint8Array(32) };
await mock.module("../../identity/internal/keys.ts", () => ({
  loadOrCreate: () => Promise.resolve(me),
  current: () => me,
  generateKeypair: () => ({ nostrPrivKey: new Uint8Array(32), nostrPubkey: "bb".repeat(32) }),
  publicKeyForPrivateKey: () => "bb".repeat(32),
  signBytes: () => Promise.resolve(new Uint8Array(64)),
  verifyBytes: () => Promise.resolve(true),
}));
await mock.module("../../neighbors/identity.ts", () => ({
  getIdentity: () => Promise.resolve({ hostname: "here" }),
}));
await mock.module("./device-roster.ts", () => ({
  announceDeviceRoster: () => Promise.resolve(),
  startDeviceRoster: () => Promise.resolve(),
  stopDeviceRoster: () => Promise.resolve(),
  getAccountDevices: () => [],
  requestShareFromAccountDevice() {},
}));
const network = property("test.offline.network", /** @type {string} */ ("offline"));
await mock.module("../../yorenet.ts", () => ({
  networkState: network,
  getState: () => network.get(),
  // No relay answers.
  ensureOnline: () => Promise.reject(new Error("relays-unreachable")),
}));
/** The folders being synced now. @type {string[]} */
const synced = [];
/** How often one began to be, and what it waits for then. */
const joins = { count: 0, wait: Promise.resolve() };
await mock.module("./lobby.ts", () => ({
  /** @param {{ id: string; localRoot: string }} share */
  joinShareRoom: async ({ id, localRoot }) => {
    if (network.get() !== "online") throw notOnline();
    joins.count++;
    await joins.wait;
    synced.push(localRoot);
    return {
      shareId: id,
      peers: new Map(),
      actions: {},
      leave: () => {
        synced.splice(synced.indexOf(localRoot), 1);
        return Promise.resolve();
      },
      announce: () => Promise.resolve(),
    };
  },
}));

const { createShare, joinShare, listShares, setSharePaused } = await import("./shares.ts");
const { startSync, stop } = await import("./bootstrap.ts");
const { getSnapshot } = await import("./status.ts");

/** @param {() => boolean} is */
async function until(is) {
  for (let left = 400; !is(); left--) {
    assert.ok(left, "it never came");
    await Bun.sleep(10);
  }
}
/** What the user is shown. */
const shown = () => getSnapshot().shares.map(({ localRoot }) => localRoot);
const [notes, plans, theirs] = [
  join(syncFolder, "Notes"),
  join(home, "Work/Plans"),
  join(syncFolder, "Shared Sync"),
];

if (mode === "offline") {
  mkdirSync(plans, { recursive: true });
  await startSync();
  const made = await createShare({ name: "Notes" });
  assert.equal(made.localRoot, notes);
  assert.deepEqual(shown(), [notes]);
  await createShare({ name: "Plans", localRoot: plans });
  await joinShare({ secret: "one", hostPubkey: "cc".repeat(32) });
  const inOrder = (/** @type {readonly string[]} */ paths) =>
    [...paths].sort((a, b) => (a < b ? -1 : 1));
  const all = inOrder([notes, plans, theirs]);
  assert.deepEqual(inOrder(shown()), all);
  // Pausing one and going on with it is no failure either.
  await setSharePaused(made.id, true);
  await setSharePaused(made.id, false);
  assert.deepEqual(synced, []);
  network.set("online");
  await until(() => synced.length === 3);
  assert.deepEqual(inOrder(synced), all);
  // They are there while it is away again, and go on once more.
  network.set("offline");
  await until(() => synced.length === 0 && shown().length === 3);
  assert.equal(getSnapshot().enabled, true);
  network.set("online");
  await until(() => synced.length === 3);
  await stop();
} else if (mode === "restart") {
  await startSync();
  await createShare({ name: "Notes" });
  await stop();
  await startSync();
  assert.deepEqual(shown(), [notes]);
  network.set("online");
  await until(() => synced.length === 1);
  await stop();
} else if (mode === "back-soon") {
  await startSync();
  await createShare({ name: "Notes" });
  const { promise, resolve } = Promise.withResolvers();
  joins.wait = promise.then(() => {});
  network.set("online");
  await until(() => joins.count === 1);
  // It goes and is back before the share has started.
  network.set("offline");
  network.set("online");
  resolve(null);
  await until(() => joins.count === 2 && synced.length === 1);
  await stop();
} else if (mode === "disk-full") {
  mkdirSync(plans, { recursive: true });
  writeFileSync(join(plans, "today.txt"), "mine");
  isFull = true;
  const full = { code: "ENOSPC" };
  await assert.rejects(createShare({ name: "Notes" }), full);
  await assert.rejects(joinShare({ secret: "one", hostPubkey: "cc".repeat(32) }), full);
  const deep = join(home, "Work/New/Deep");
  await assert.rejects(createShare({ name: "Deep", localRoot: deep }), full);
  await assert.rejects(createShare({ name: "Plans", localRoot: plans }), full);
  assert.deepEqual(await listShares(), []);
  // What was made for them is gone, and what was there is not touched.
  for (const path of [notes, theirs, join(home, "Work/New")]) assert.ok(!existsSync(path), path);
  assert.ok(existsSync(join(plans, "today.txt")));
  // A file that came meanwhile stays, also one that a list leaves out.
  written = join(notes, ".hidden");
  await assert.rejects(createShare({ name: "Notes" }), full);
  assert.ok(existsSync(written));
  rmSync(notes, { recursive: true });
  written = null;
  isFull = false;
  // Tried again, it has the name it was given.
  assert.equal((await createShare({ name: "Notes" })).localRoot, notes);
} else throw new Error(`no mode ${String(mode)}`);
process.exit(0);
