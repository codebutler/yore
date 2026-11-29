import { required } from "../../sdk/std/testing/required.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { createNativeSqliteUserFsStorage } from "../../sdk/system/files/internal/backends/native-sqlite-user-fs.ts";
import { USER_FS_ROOT_ID } from "../../sdk/system/files/internal/user-fs-contract.ts";
import { inventoryUserFs } from "../../sdk/system/files/internal/user-fs-inventory.ts";
import { exportUserFsTransfer } from "../../sdk/system/files/internal/user-fs-transfer.ts";
import { stageUserFsTransfer } from "./stage-user-fs-transfer.ts";

test("stages a VFS section with bytes, version IDs and metadata, and discards a corrupt stage", async () => {
  const root = mkdtempSync(join(tmpdir(), "yore-vfs-stage-test-"));
  const sourceRoot = join(root, "source");
  mkdirSync(sourceRoot);
  const source = createNativeSqliteUserFsStorage({ rootDirectory: sourceRoot });
  await source.ready();
  const record = {
    id: "letter",
    parentId: USER_FS_ROOT_ID,
    name: "letter.txt",
    type: "file",
    modifiedAt: 2,
    body: "new",
    blob: new Blob([new Uint8Array(300_000).fill(42)]),
    forks: { rsrc: new Blob([new Uint8Array([7, 8, 9])]) },
  };
  try {
    const prepared = await source.prepareInput(record);
    await source.write((tx) => tx.putRecord(prepared as typeof record));
    await source.importVersionSnapshot({
      vid: 63,
      recordId: record.id,
      ts: 1,
      size: 3,
      snapshot: { ...record, body: "old" },
      label: "Before edit",
      reason: "checkpoint",
    });
    await source.write(async (tx) => {
      await tx.ledger.putSession({
        sid: "s1",
        recordId: record.id,
        app: "text",
        implicit: false,
        startedAt: 1,
        endedAt: 2,
        lastWriteAt: 2,
        writes: 1,
        openVid: 63,
        closeVid: 63,
        participants: [],
      });
      await tx.ledger.putState({
        recordId: record.id,
        rev: 1,
        capturedRev: 0,
        capturedVid: 63,
        lastSid: null,
        lastWriteAt: 2,
        burstStart: 1,
      });
    });
    const chunks: Uint8Array[] = [];
    for await (const chunk of exportUserFsTransfer(await inventoryUserFs(source)))
      chunks.push(chunk);
    const transfer = join(root, "export.ndjson");
    await Bun.write(transfer, new Blob(chunks));
    const destination = join(root, "stage");
    await stageUserFsTransfer(transfer, destination);
    expect(
      JSON.parse(readFileSync(join(destination, "vfs-import-receipt.json"), "utf8")),
    ).toMatchObject({ section: "user-fs", records: 2, versions: 1, sessions: 1, states: 1 });
    const imported = createNativeSqliteUserFsStorage({ rootDirectory: destination });
    try {
      const got = await imported.read(async (tx) => ({
        record: await tx.getRecord("letter"),
        version: await tx.getVersion(63),
        state: await tx.ledger.getState("letter"),
        session: await tx.ledger.getSession("s1"),
      }));
      expect(got.record?.body).toBe("new");
      expect(got.version?.snapshot.body).toBe("old");
      expect(got.version?.label).toBe("Before edit");
      expect(got.state?.capturedVid).toBe(63);
      expect(got.session?.openVid).toBe(63);
      expect(
        (required(got.record, "scripts/native/stage-user-fs-transfer.test.ts:86").blob as Blob)
          .size,
      ).toBe(300_000);
      const payload = new Uint8Array(
        await (
          required(got.record, "scripts/native/stage-user-fs-transfer.test.ts:87").blob as Blob
        ).arrayBuffer(),
      );
      expect(payload[0]).toBe(42);
      expect(payload.at(-1)).toBe(42);
      expect([
        ...new Uint8Array(
          await (
            required(
              required(got.record, "scripts/native/stage-user-fs-transfer.test.ts:90").forks,
              "scripts/native/stage-user-fs-transfer.test.ts:90",
            ).rsrc as Blob
          ).arrayBuffer(),
        ),
      ]).toEqual([7, 8, 9]);
    } finally {
      await imported.dispose();
    }

    const tampered = join(root, "tampered.ndjson");
    writeFileSync(tampered, readFileSync(transfer, "utf8").replace("letter.txt", "better.txt"));
    const rejected = join(root, "rejected");
    {
      expect(stageUserFsTransfer(tampered, rejected)).rejects.toThrow("hash mismatch");
      await Promise.resolve();
    }
    expect(existsSync(rejected)).toBe(false);
    {
      expect(stageUserFsTransfer(transfer, destination)).rejects.toThrow();
      await Promise.resolve();
    }
    expect(existsSync(join(destination, "vfs-import-receipt.json"))).toBe(true);

    const inventory = await inventoryUserFs(source);
    const legacy = {
      ...inventory,
      sessions: inventory.sessions.map((session) => ({
        ...session,
        tab: undefined,
        participants: [{ name: "Alex", pubkey: undefined }],
      })),
      async *versions() {
        for await (const row of inventory.versions()) {
          const { session: _session, reason: _reason, label: _label, ...withoutOptional } = row;
          yield withoutOptional;
        }
      },
    };
    const legacyTransfer = join(root, "legacy.ndjson");
    const legacyChunks: Uint8Array[] = [];
    for await (const chunk of exportUserFsTransfer(legacy)) legacyChunks.push(chunk);
    await Bun.write(legacyTransfer, new Blob(legacyChunks));
    await stageUserFsTransfer(legacyTransfer, join(root, "legacy-stage"));
  } finally {
    await source.dispose();
  }
});
