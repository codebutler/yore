import { required as requireFixture } from "../../../std/testing/required.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync } from "node:fs";
import { expect, test } from "bun:test";
import { createNativeSqliteUserFsStorage } from "./backends/native-sqlite-user-fs.ts";
import { USER_FS_ROOT_ID, type UserRecord } from "./user-fs-contract.ts";
import { inventoryUserFs } from "./user-fs-inventory.ts";
import { exportUserFsTransfer, parseUserFsTransfer } from "./user-fs-transfer.ts";

test("streams a complete VFS section with parent order, history, and bounded Blob chunks", async () => {
  const parent = mkdtempSync(join(tmpdir(), "yore-vfs-transfer-"));
  const root = join(parent, "source");
  mkdirSync(root);
  const storage = createNativeSqliteUserFsStorage({ rootDirectory: root });
  await storage.ready();
  try {
    const folder: UserRecord = {
      id: "z-folder",
      parentId: USER_FS_ROOT_ID,
      name: "folder",
      type: "folder",
      modifiedAt: 1,
    };
    const bytes = new Uint8Array(300_000);
    for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
    const record: UserRecord = {
      id: "a-document",
      parentId: folder.id,
      name: "draft.txt",
      type: "file",
      modifiedAt: 2,
      blob: new Blob([bytes], { type: "application/octet-stream" }),
      forks: { rsrc: new Blob([new Uint8Array([9, 8])]) },
    };
    const prepared = await storage.prepareInput(record);
    await storage.write(async (tx) => {
      await tx.putRecord(folder);
      await tx.putRecord(prepared as UserRecord);
    });
    await storage.importVersionSnapshot({
      vid: 17,
      recordId: record.id,
      ts: 1,
      size: 3,
      snapshot: { ...record, blob: new Blob([new Uint8Array([1, 2, 3])]) },
      label: "Named checkpoint",
      reason: "checkpoint",
      session: "s1",
    });
    await storage.write(async (tx) => {
      await tx.ledger.putSession({
        sid: "s1",
        recordId: record.id,
        app: "text",
        implicit: false,
        startedAt: 1,
        endedAt: 2,
        lastWriteAt: 2,
        writes: 1,
        openVid: 17,
        closeVid: 17,
        participants: [],
      });
      await tx.ledger.putState({
        recordId: record.id,
        rev: 1,
        capturedRev: 0,
        capturedVid: 17,
        lastSid: "s1",
        lastWriteAt: 2,
        burstStart: 1,
      });
    });

    const inventory = await inventoryUserFs(storage);
    const chunks: Uint8Array[] = [];
    for await (const chunk of exportUserFsTransfer(inventory)) chunks.push(chunk);
    const content = new Uint8Array(chunks.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
      content.set(chunk, offset);
      offset += chunk.length;
    }
    const source = async function* () {
      for (let offset = 0; offset < content.length; offset += 31_337)
        yield await Promise.resolve(content.subarray(offset, offset + 31_337));
    };
    const items = [];
    for await (const item of parseUserFsTransfer(source())) items.push(item);
    expect(items.map((item) => item.kind)).toEqual([
      "head",
      "record",
      "record",
      "record",
      "version",
      "session",
      "state",
      "end",
    ]);
    const records = items
      .filter((item) => item.kind === "record")
      .map((item) => item.value as UserRecord);
    expect(records.map((item) => item.id)).toEqual([USER_FS_ROOT_ID, folder.id, record.id]);
    expect([...new Uint8Array(await (records[2].blob as Blob).arrayBuffer())]).toEqual([...bytes]);
    expect([
      ...new Uint8Array(
        await (
          requireFixture(
            records[2].forks,
            "user-fs-transfer.test.ts:105: expected records[2].forks",
          ).rsrc as Blob
        ).arrayBuffer(),
      ),
    ]).toEqual([9, 8]);
    const version = items.find((item) => item.kind === "version")?.value as {
      vid: number;
      label: string;
    };
    expect(version).toMatchObject({ vid: 17, label: "Named checkpoint" });
    expect(items.at(-1)).toMatchObject({
      kind: "end",
      counts: {
        records: 3,
        versions: 1,
        sessions: 1,
        states: 1,
      },
    });

    const altered = new TextEncoder().encode(
      new TextDecoder().decode(content).replace("draft.txt", "craft.txt"),
    );
    {
      expect(
        (async () => {
          for await (const _item of parseUserFsTransfer(
            (async function* () {
              yield await Promise.resolve(altered);
            })(),
          )) {
            // Reading every item is necessary to validate the final digest.
          }
        })(),
      ).rejects.toThrow("hash mismatch");
      await Promise.resolve();
    }

    // A malformed chunk must be bounded before base64 decoding allocates bytes.
    const oversized = new TextDecoder().decode(content).trimEnd().split("\n");
    const chunkIndex = oversized.findIndex((line) => {
      const parsed: unknown = JSON.parse(line);
      return Array.isArray(parsed) && parsed[0] === "chunk";
    });
    expect(chunkIndex).toBeGreaterThan(0);
    const chunk: unknown = JSON.parse(oversized[chunkIndex]);
    if (
      !Array.isArray(chunk) ||
      chunk.length < 4 ||
      chunk[0] !== "chunk" ||
      typeof chunk[1] !== "number" ||
      typeof chunk[2] !== "number" ||
      typeof chunk[3] !== "string"
    ) {
      throw new Error("Transfer fixture is missing a valid Blob chunk");
    }
    chunk[3] = "A".repeat(400_000);
    oversized[chunkIndex] = JSON.stringify(chunk);
    {
      expect(
        (async () => {
          for await (const _item of parseUserFsTransfer(
            (async function* () {
              yield await Promise.resolve(new TextEncoder().encode(oversized.join("\n") + "\n"));
            })(),
          )) {
            // Consume until the first malformed chunk.
          }
        })(),
      ).rejects.toThrow("Blob chunk is too large");
      await Promise.resolve();
    }
  } finally {
    await storage.dispose();
  }
});
