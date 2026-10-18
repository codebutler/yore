#!/usr/bin/env bun
// Stage only the userFS section of a browser profile. Activation waits for
// every other storage section and its own rollback/recovery contract (#1264).
import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createNativeSqliteUserFsStorage } from "../../sdk/system/files/internal/backends/native-sqlite-user-fs.ts";
import {
  USER_FS_ROOT_ID,
  type UserRecord,
  type VersionRow,
} from "../../sdk/system/files/internal/user-fs-contract.ts";
import { inventoryUserFs } from "../../sdk/system/files/internal/user-fs-inventory.ts";
import {
  exportUserFsTransfer,
  parseUserFsTransfer,
  type UserFsTransferItem,
} from "../../sdk/system/files/internal/user-fs-transfer.ts";
import type {
  RecordVersionState,
  SessionRow,
} from "../../sdk/system/files/internal/versions-policy.ts";

type Entry = Extract<UserFsTransferItem, { value: unknown }>;

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || value instanceof Blob)
    throw new TypeError(`Invalid VFS ${label}`);
  return value as Record<string, unknown>;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function positiveId(value: unknown): value is number {
  return nonnegative(value) && value > 0;
}

function optionalId(value: unknown): boolean {
  return value === null || positiveId(value);
}

function validateEntry(item: Entry): UserRecord | VersionRow | SessionRow | RecordVersionState {
  const row = object(item.value, item.kind);
  if (item.kind === "record") {
    if (
      typeof row.id !== "string" ||
      !row.id ||
      !(row.parentId === null || typeof row.parentId === "string") ||
      typeof row.name !== "string" ||
      typeof row.type !== "string" ||
      !finite(row.modifiedAt)
    )
      throw new TypeError("Invalid VFS record");
    return row as UserRecord;
  }
  if (item.kind === "version") {
    if (
      !positiveId(row.vid) ||
      typeof row.recordId !== "string" ||
      !row.recordId ||
      !finite(row.ts) ||
      !nonnegative(row.size) ||
      object(row.snapshot, "version snapshot").id !== row.recordId
    )
      throw new TypeError("Invalid VFS version");
    return row as VersionRow;
  }
  if (item.kind === "session") {
    if (
      typeof row.sid !== "string" ||
      !row.sid ||
      typeof row.recordId !== "string" ||
      !row.recordId ||
      typeof row.app !== "string" ||
      typeof row.implicit !== "boolean" ||
      !finite(row.startedAt) ||
      !(row.endedAt === null || finite(row.endedAt)) ||
      !(row.lastWriteAt === null || finite(row.lastWriteAt)) ||
      !nonnegative(row.writes) ||
      !optionalId(row.openVid) ||
      !optionalId(row.closeVid) ||
      !Array.isArray(row.participants)
    )
      throw new TypeError("Invalid VFS session");
    for (const participant of row.participants) {
      const person = object(participant, "session participant");
      if (
        typeof person.name !== "string" ||
        !(
          person.pubkey === undefined ||
          person.pubkey === null ||
          typeof person.pubkey === "string"
        )
      )
        throw new TypeError("Invalid VFS session participant");
    }
    return row as SessionRow;
  }
  if (
    typeof row.recordId !== "string" ||
    !row.recordId ||
    !nonnegative(row.rev) ||
    !Number.isSafeInteger(row.capturedRev) ||
    !optionalId(row.capturedVid) ||
    !(row.lastSid === null || typeof row.lastSid === "string") ||
    !finite(row.lastWriteAt) ||
    !finite(row.burstStart)
  )
    throw new TypeError("Invalid VFS version state");
  return row as RecordVersionState;
}

/** A new directory only. A failed hash, graph, or read-back removes only the
 * directory this call made; it never edits an existing profile or export. */
export async function stageUserFsTransfer(sourceFile: string, outputDirectory: string) {
  const root = resolve(outputDirectory);
  const source = Bun.file(resolve(sourceFile));
  if (!(await source.exists())) throw new Error("VFS transfer source file does not exist");
  await mkdir(root, { mode: 0o700 });
  let storage: ReturnType<typeof createNativeSqliteUserFsStorage> | undefined;
  const failures: unknown[] = [];
  let footer: Extract<UserFsTransferItem, { kind: "end" }> | null = null;
  let sawRoot = false;
  const seenRecords = new Set<string>();
  const seenSessions = new Set<string>();
  const seenStates = new Set<string>();
  try {
    storage = createNativeSqliteUserFsStorage({ rootDirectory: root });
    await storage.ready();
    for await (const item of parseUserFsTransfer(source.stream())) {
      if (item.kind === "head") continue;
      if (item.kind === "end") {
        footer = item;
        continue;
      }
      const value = validateEntry(item);
      if (item.kind === "record") {
        const record = value as UserRecord;
        if (seenRecords.has(record.id) || (!sawRoot && record.id !== USER_FS_ROOT_ID))
          throw new Error("VFS transfer has a duplicate inode or does not start with its root");
        seenRecords.add(record.id);
        if (record.id === USER_FS_ROOT_ID) sawRoot = true;
        const prepared = await storage.prepareInput(record);
        await storage.write((tx) => tx.putRecord(prepared as UserRecord));
      } else if (item.kind === "version") {
        await storage.importVersionSnapshot(value as VersionRow);
      } else if (item.kind === "session") {
        const session = value as SessionRow;
        if (seenSessions.has(session.sid)) throw new Error("Duplicate VFS session");
        seenSessions.add(session.sid);
        await storage.write((tx) => tx.ledger.putSession(session));
      } else {
        const state = value as RecordVersionState;
        if (seenStates.has(state.recordId)) throw new Error("Duplicate VFS version state");
        seenStates.add(state.recordId);
        await storage.write((tx) => tx.ledger.putState(state));
      }
    }
    if (!footer || !sawRoot) throw new Error("VFS transfer is incomplete");
    const inventory = await inventoryUserFs(storage);
    if (
      inventory.headers.length !== footer.counts.records ||
      inventory.versionIds.length !== footer.counts.versions ||
      inventory.sessions.length !== footer.counts.sessions ||
      inventory.states.length !== footer.counts.states
    )
      throw new Error("Staged VFS graph differs from its export");
    let rereadHash: string | null = null;
    for await (const line of exportUserFsTransfer(inventory)) {
      const text = new TextDecoder().decode(line);
      if (text.startsWith('["end",'))
        rereadHash = (JSON.parse(text) as [string, unknown, string])[2];
    }
    if (rereadHash !== footer.sha256)
      throw new Error("Staged VFS bytes or metadata differ from the export");
    await writeFile(
      `${root}/vfs-import-receipt.json`,
      JSON.stringify({
        schema: 1,
        section: "user-fs",
        sha256: footer.sha256,
        ...footer.counts,
      }) + "\n",
    );
  } catch (error) {
    failures.push(error);
  }
  if (storage)
    try {
      await storage.dispose();
    } catch (error) {
      failures.push(error);
    }
  if (failures.length) {
    try {
      await rm(root, { recursive: true, force: true });
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    throw new AggregateError(failures, "VFS staging failed");
  }
}

if (import.meta.main) {
  const [source, destination] = process.argv.slice(2);
  if (!source || !destination)
    throw new Error(
      "Usage: bun scripts/native/stage-user-fs-transfer.ts <export.ndjson> <new-directory>",
    );
  await stageUserFsTransfer(source, destination);
  console.log(`Staged userFS section in ${resolve(destination)}`);
}
