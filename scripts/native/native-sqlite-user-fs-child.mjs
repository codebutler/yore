#!/usr/bin/env bun

import { Database } from "bun:sqlite";
import { z } from "zod";
import { configurationSchema } from "./native-sqlite-probe-protocol.mjs";
/** @import {UserRecord} from "../../sdk/system/files/internal/user-fs-contract.ts" */

import {
  NATIVE_SQLITE_USER_FS_DATABASE_FILE,
  createNativeSqliteUserFs,
  createNativeSqliteUserFsStorage,
} from "../../sdk/system/files/internal/backends/native-sqlite-user-fs.ts";
import { USER_FS_ROOT_ID } from "../../sdk/system/files/internal/user-fs-contract.ts";

const configuration = configurationSchema.parse(JSON.parse(process.argv[2] || "null"));
const { mode, rootDirectory } = configuration;

/** @param {string} type
 * @param {Record<string, unknown>} [details] */
function send(type, details = {}) {
  process.stdout.write(
    `${JSON.stringify({ type, pid: process.pid, mode, rootDirectory, ...details })}\n`,
  );
}

/** @param {Blob} blob */
async function blobBytes(blob) {
  return [...new Uint8Array(await blob.arrayBuffer())];
}

/** @param {(UserRecord & {path?:string | null}) | null} record */
async function recordEvidence(record) {
  if (!record) return null;
  const parts = Array.isArray(record.blobs)
    ? await Promise.all(
        z
          .array(z.instanceof(Blob))
          .parse(record.blobs)
          .map(async (blob) => ({ type: blob.type, bytes: await blobBytes(blob) })),
      )
    : record.blob instanceof Blob
      ? [{ type: record.blob.type, bytes: await blobBytes(record.blob) }]
      : [];
  /** @type {Record<string, {type:string,bytes:number[]}>} */
  const forks = {};
  for (const [name, blob] of Object.entries(
    z.record(z.string(), z.instanceof(Blob)).parse(record.forks || {}),
  )) {
    forks[name] = { type: blob.type, bytes: await blobBytes(blob) };
  }
  return {
    id: record.id,
    path: record.path ?? null,
    body: record.body ?? null,
    type: record.type,
    mime: record.mime ?? null,
    parts,
    forks,
  };
}

function databaseChecks() {
  const path = `${rootDirectory}/${NATIVE_SQLITE_USER_FS_DATABASE_FILE}`;
  const database = new Database(path, { readonly: true, strict: true });
  try {
    return {
      integrityCheck: database.query("PRAGMA integrity_check").all(),
      foreignKeyCheck: database.query("PRAGMA foreign_key_check").all(),
    };
  } finally {
    database.close();
  }
}

function waitForParentCommand() {
  return new Promise((resolve, reject) => {
    process.stdin.resume();
    process.stdin.once("data", resolve);
    process.stdin.once("end", () => {
      reject(new Error("parent command pipe closed"));
    });
    process.stdin.once("error", reject);
  });
}

async function writeSeed() {
  const fs = createNativeSqliteUserFs({ rootDirectory });
  try {
    await fs.init();
    await fs.mkdir("/Documents");
    const parts = [
      new Blob([new Uint8Array([1, 2])], { type: "application/octet-stream" }),
      new Blob([new Uint8Array([3])], { type: "application/octet-stream" }),
    ];
    const created = await fs.write("/Documents/native.bin", {
      type: "file",
      body: "before",
      blobs: parts,
      forks: {
        rsrc: new Blob([new Uint8Array([4, 5])], {
          type: "application/x-mac-resource-fork",
        }),
      },
      mime: "application/octet-stream",
      size: 3,
    });
    // An immediate patch belongs to the same implicit edit burst. Establish
    // the historical state explicitly so this durability probe tests reopening
    // and restoring known content rather than depending on burst timing.
    const checkpoint = await fs.checkpointById(created.id);
    if (!checkpoint) throw new Error("Seed history checkpoint was not retained");
    // New text alone would replace the blob parts (user-fs-core's `patched`);
    // this probe keeps them, to check that both survive a reopen.
    const updated = await fs.patchById(created.id, { body: "after", blobs: parts });
    const versions = await fs.listVersionsById(created.id);
    await fs.dispose();
    send("closed", {
      record: await recordEvidence(updated),
      versions,
    });
  } catch (error) {
    await fs.dispose().catch(() => {});
    throw error;
  }
}

async function reopenAndRestore() {
  const fs = createNativeSqliteUserFs({ rootDirectory });
  try {
    await fs.init();
    const beforeRestore = await fs.read("/Documents/native.bin");
    const versionsBefore = await fs.listVersionsById(beforeRestore.id);
    if (configuration.versionId === undefined) throw new Error("Restore version ID is absent");
    const prior = await fs.readVersionById(beforeRestore.id, configuration.versionId);
    const restored = await fs.restoreVersionById(beforeRestore.id, configuration.versionId);
    const versionsAfter = await fs.listVersionsById(beforeRestore.id);
    await fs.dispose();
    send("reopened-restored", {
      beforeRestore: await recordEvidence(beforeRestore),
      prior: prior
        ? {
            ...prior,
            snapshot: await recordEvidence({ ...prior.snapshot, path: beforeRestore.path }),
          }
        : null,
      restored: await recordEvidence(restored),
      versionsBefore,
      versionsAfter,
      checks: databaseChecks(),
    });
  } catch (error) {
    await fs.dispose().catch(() => {});
    throw error;
  }
}

async function commitAndHold() {
  const fs = createNativeSqliteUserFs({ rootDirectory });
  try {
    await fs.init();
    const record = await fs.write("/committed.bin", {
      type: "file",
      body: "committed-body",
      blobs: [new Blob([new Uint8Array([21, 22])]), new Blob([new Uint8Array([23])])],
      forks: { rsrc: new Blob([new Uint8Array([24])], { type: "application/x-fork" }) },
      size: 3,
    });
    send("committed", { record: await recordEvidence(record) });
    await waitForParentCommand();
    await fs.dispose();
  } catch (error) {
    await fs.dispose().catch(() => {});
    throw error;
  }
}

async function armUncommitted() {
  const storage = createNativeSqliteUserFsStorage({ rootDirectory });
  try {
    await storage.ready();
    const prepared = await storage.prepareInput({ body: "must-roll-back" });
    await storage.write(async (transaction) => {
      await transaction.putRecord({
        ...prepared,
        id: "uncommitted-id",
        parentId: USER_FS_ROOT_ID,
        name: "uncommitted",
        type: "file",
        modifiedAt: 1,
      });
      send("armed-uncommitted", { id: "uncommitted-id", path: "/uncommitted" });
      await waitForParentCommand();
    });
    await storage.dispose();
  } catch (error) {
    await storage.dispose().catch(() => {});
    throw error;
  }
}

async function verifyRecord() {
  const fs = createNativeSqliteUserFs({ rootDirectory });
  try {
    await fs.init();
    if (configuration.path === undefined) throw new Error("Verification path is absent");
    const record = await fs.stat(configuration.path);
    await fs.dispose();
    send("verified", {
      record: await recordEvidence(record),
      checks: databaseChecks(),
    });
  } catch (error) {
    await fs.dispose().catch(() => {});
    throw error;
  }
}

async function writeIsolated() {
  const fs = createNativeSqliteUserFs({ rootDirectory });
  try {
    await fs.init();
    const record = await fs.write("/shared-name", {
      type: "file",
      body: configuration.body,
    });
    await fs.dispose();
    send("isolated-written", { record: await recordEvidence(record), checks: databaseChecks() });
  } catch (error) {
    await fs.dispose().catch(() => {});
    throw error;
  }
}

send("ready");

try {
  if (mode === "write-seed") await writeSeed();
  else if (mode === "reopen-restore") await reopenAndRestore();
  else if (mode === "commit-hold") await commitAndHold();
  else if (mode === "uncommitted-hold") await armUncommitted();
  else if (mode === "verify-record") await verifyRecord();
  else if (mode === "write-isolated") await writeIsolated();
  else throw new Error(`Unknown native SQLite child mode: ${mode}`);
} catch (error) {
  send("fatal", { error: String(error instanceof Error ? error.stack || error : error) });
  process.exitCode = 1;
}
