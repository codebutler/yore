import { fixturePromise } from "../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeServiceStorage } from "../../scripts/native/desktop.ts";
import { resetNativeProfile } from "../../scripts/native/session-profile.ts";
import { bindServiceStorageHost, type ServiceStorageTransaction } from "./service-storage-host.ts";
import {
  recordUpload,
  listUploads,
  markUploadDeleted,
  removeUploadRow,
} from "../system/nostr/internal/audit.ts";
import {
  kvGet,
  kvSet,
  kvDelete,
  kvClear,
  kvSnapshot,
  kvVersions,
  kvVersionedKeys,
  kvRestore,
  kvDeleteVersions,
} from "../system/web/storage.ts";

function snapshot(text: string) {
  const value: unknown = JSON.parse(text);
  if (
    !value ||
    typeof value !== "object" ||
    !("rows" in value) ||
    !("versions" in value) ||
    !("value" in value) ||
    !("serving" in value)
  )
    throw new Error("Expected a service-storage snapshot");
  const records = (rows: unknown): Record<string, unknown>[] => {
    if (!Array.isArray(rows)) throw new Error("Expected snapshot records");
    return rows.map((row: unknown) => {
      if (!row || typeof row !== "object" || Array.isArray(row))
        throw new Error("Expected a snapshot record");
      return row as Record<string, unknown>;
    });
  };
  return {
    rows: records(value.rows),
    versions: records(value.versions),
    value: value.value,
    serving: value.serving,
  };
}

const child = join(import.meta.dir, "../../scripts/native/service-storage-child.ts");

test("Nostr uploads and YoreWeb values survive a fresh Bun process", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yore-services-process-"));
  try {
    await writeFile(join(profile, "keep.txt"), "outside service storage");
    for (const mode of ["write", "read"]) {
      const process = Bun.spawn(["bun", child, profile, mode], { stdout: "pipe", stderr: "pipe" });
      const [code, output, errors] = await Promise.all([
        process.exited,
        new Response(process.stdout).text(),
        new Response(process.stderr).text(),
      ]);
      expect(code).toBe(0);
      expect(errors).toBe("");
      if (mode === "read") {
        const state = snapshot(output);
        expect(state.rows).toHaveLength(1);
        expect(state.rows[0].sourceApp).toBe("fixture");
        expect(state.value).toEqual({ count: 2, nested: ["a", null] });
        expect(state.versions).toHaveLength(1);
        expect(state.versions[0].value).toEqual({ count: 1, nested: ["a", null] });
        expect(state.serving).toBe(false);
      }
    }
    await resetNativeProfile(profile);
    const resetProcess = Bun.spawn(["bun", child, profile, "read"], { stdout: "pipe" });
    const [resetCode, resetOutput] = await Promise.all([
      resetProcess.exited,
      new Response(resetProcess.stdout).text(),
    ]);
    expect(resetCode).toBe(0);
    const resetState = snapshot(resetOutput);
    expect(resetState.rows).toEqual([]);
    expect(resetState.value).toBeNull();
    expect(resetState.versions).toEqual([]);
    expect(resetState.serving).toBe(true);
    expect(await readFile(join(profile, "keep.txt"), "utf8")).toBe("outside service storage");
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test("service policies share SQLite transactions, preserve rollback identity, and await owner disposal", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yore-services-transaction-"));
  const owner = createNativeServiceStorage(profile);
  const release = bindServiceStorageHost(owner);
  try {
    const row = await recordUpload({
      sha256: "bb".repeat(32),
      url: "https://example.invalid/x",
      server: "https://example.invalid",
      mime: "image/png",
      size: 1,
      uploadedAt: 20,
      sourceApp: "fixture",
    });
    await markUploadDeleted(row.id, 35);
    expect(await listUploads({ includeDeleted: false })).toEqual([]);
    expect((await listUploads())[0]?.deletedAt).toBe(35);
    await removeUploadRow(row.id);
    expect(await listUploads()).toEqual([]);

    for (let i = 0; i < 7; i++) await kvSet("counter", i);
    expect((await kvVersions("counter")).map((v) => v.value)).toEqual([5, 4, 3, 2, 1]);
    await kvDelete("counter");
    expect(await kvGet("counter")).toBeNull();
    expect((await kvVersions("counter"))[0]?.value).toBe(6);
    await kvRestore("counter", 5);
    await kvSet("other", "keep");
    await kvClear();
    expect(await kvSnapshot()).toEqual({});
    expect(await kvVersionedKeys()).toEqual(["counter", "other"]);
    await kvDeleteVersions("other");
    expect(await kvVersionedKeys()).toEqual(["counter"]);

    {
      expect(
        owner.transaction("nostr", ["uploads"], "readwrite", async (tx) => {
          await tx.put("uploads", "different-key", { id: "row-id" });
        }),
      ).rejects.toThrow("Upload row id does not match");
      await Promise.resolve();
    }
    await owner.transaction("nostr", ["uploads"], "readonly", async (tx) => {
      expect(await tx.entries("uploads")).toEqual([]);
    });

    const failure = new Error("injected transaction failure");
    {
      expect(
        owner.transaction("web", ["kv", "kv-versions"], "readwrite", async (tx) => {
          await tx.put("kv-versions", "rolled-back", [{ ts: 1, value: "old" }]);
          await tx.put("kv", "rolled-back", "new");
          throw failure;
        }),
      ).rejects.toBe(failure);
      await Promise.resolve();
    }
    expect(await kvGet("rolled-back")).toBeNull();
    expect(await kvVersions("rolled-back")).toEqual([]);

    let unblock!: () => void;
    const pending = owner.transaction("web", ["kv"], "readwrite", async (tx) => {
      await new Promise<void>((resolve) => {
        unblock = resolve;
      });
      await tx.put("kv", "in-flight", "committed");
    });
    await Promise.resolve();
    const disposal = owner.dispose();
    expect(owner.dispose()).toBe(disposal);
    unblock();
    await pending;
    await disposal;
    {
      expect(
        owner.transaction("web", ["kv"], "readonly", () => fixturePromise(() => null)),
      ).rejects.toThrow("disposed");
      await Promise.resolve();
    }
    release();
    const reopened = createNativeServiceStorage(profile);
    const unbind = bindServiceStorageHost(reopened);
    try {
      expect(await kvGet("in-flight")).toBe("committed");
      expect((await kvVersions("counter")).length).toBeGreaterThan(0);
    } finally {
      unbind();
      await reopened.dispose();
    }
  } finally {
    release();
    await owner.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});

test("retained SQLite transaction handles cannot escape commit, rollback, or owner teardown", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yore-services-handle-"));
  const owner = createNativeServiceStorage(profile);
  const ended = async (tx: ServiceStorageTransaction) => {
    {
      expect(tx.get("kv", "after-commit")).rejects.toThrow("Service transaction has ended");
      await Promise.resolve();
    }
    {
      expect(tx.put("kv", "after-commit", "escaped")).rejects.toThrow(
        "Service transaction has ended",
      );
      await Promise.resolve();
    }
    {
      expect(tx.delete("kv", "committed")).rejects.toThrow("Service transaction has ended");
      await Promise.resolve();
    }
    {
      expect(tx.clear("kv")).rejects.toThrow("Service transaction has ended");
      await Promise.resolve();
    }
    {
      expect(tx.entries("kv")).rejects.toThrow("Service transaction has ended");
      await Promise.resolve();
    }
  };
  try {
    let committed!: ServiceStorageTransaction;
    await owner.transaction("web", ["kv"], "readwrite", async (tx) => {
      committed = tx;
      await tx.put("kv", "committed", "yes");
    });
    await ended(committed);

    const failure = new Error("callback failed");
    let rolledBack!: ServiceStorageTransaction;
    {
      expect(
        owner.transaction("web", ["kv"], "readwrite", async (tx) => {
          rolledBack = tx;
          await tx.put("kv", "rolled-back", "no");
          throw failure;
        }),
      ).rejects.toBe(failure);
      await Promise.resolve();
    }
    await ended(rolledBack);

    let readOnly!: ServiceStorageTransaction;
    await owner.transaction("web", ["kv"], "readonly", async (tx) => {
      readOnly = tx;
      expect(await tx.get("kv", "committed")).toBe("yes");
      {
        expect(tx.put("kv", "read-only", "no")).rejects.toThrow("readonly");
        await Promise.resolve();
      }
    });
    await ended(readOnly);

    await owner.transaction("web", ["kv"], "readwrite", async (tx) => {
      {
        expect(committed.put("kv", "after-commit", "escaped")).rejects.toThrow(
          "Service transaction has ended",
        );
        await Promise.resolve();
      }
      {
        expect(rolledBack.clear("kv")).rejects.toThrow("Service transaction has ended");
        await Promise.resolve();
      }
      await tx.put("kv", "later", "yes");
    });
    await owner.transaction("web", ["kv"], "readonly", async (tx) => {
      expect(await tx.get("kv", "after-commit")).toBeNull();
      expect(await tx.get("kv", "rolled-back")).toBeNull();
      expect(await tx.get("kv", "committed")).toBe("yes");
      expect(await tx.get("kv", "later")).toBe("yes");
    });

    await owner.dispose();
    await ended(committed);
    {
      expect(
        owner.transaction("web", ["kv"], "readonly", () => fixturePromise(() => null)),
      ).rejects.toThrow("disposed");
      await Promise.resolve();
    }
  } finally {
    await owner.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});

test("program databases live in the native service store; bytes survive and prefixes select one scope", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yore-program-db-"));
  const { orderedKey, orderedKeyPrefix, programDatabase } = await import("../system/database.ts");
  let storage = createNativeServiceStorage(profile);
  let release = bindServiceStorageHost(storage);
  try {
    const chat = programDatabase("chat");
    await chat.put("messages", orderedKey("room:a", 2), { ts: 2 });
    await chat.put("messages", orderedKey("room:a", 1), { ts: 1 });
    await chat.put("messages", orderedKey("room:ab", 1), { ts: 9 });
    await programDatabase("wire").put("partials", "r1", { blob: new Uint8Array([1, 2, 3]) });
    release();
    await storage.dispose();
    storage = createNativeServiceStorage(profile);
    release = bindServiceStorageHost(storage);
    expect(
      (await programDatabase("chat").entries("messages", orderedKeyPrefix("room:a"))).map(
        ([, value]) => value,
      ),
    ).toEqual([{ ts: 1 }, { ts: 2 }]);
    const partial = await programDatabase("wire").get<{ blob: Uint8Array }>("partials", "r1");
    expect([...(partial?.blob ?? [])]).toEqual([1, 2, 3]);
  } finally {
    release();
    await storage.dispose();
    await rm(profile, { recursive: true, force: true });
  }
});
