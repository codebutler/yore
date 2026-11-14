import { expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestServiceStorage } from "../../sdk/platform/service-storage-test-fixture.ts";
import { exportProfileStorage } from "../../sdk/platform/profile-transfer.ts";
import type { StorageHost } from "../../sdk/platform/storage-host.ts";
import { createNativeServiceStorage, createNativeStorage } from "./desktop.ts";
import { stageProfileStorage } from "./stage-profile-storage.ts";

function sourceSettings(): StorageHost {
  const local = new Map([["yore.theme", "dark"]]);
  return {
    local: {
      get: (key) => local.get(key) ?? null,
      set: (key, value) => void local.set(key, value),
      delete: (key) => void local.delete(key),
      clear: () => {
        local.clear();
      },
      entries: () => [...local],
    },
    session: {
      get: () => null,
      set: () => {},
      delete: () => {},
      clear: () => {},
      entries: () => [],
    },
    onLocalChange: () => () => {},
  };
}

test("stages preferences and service rows in a new native root and verifies their digest", async () => {
  const parent = await mkdtemp(join(tmpdir(), "yore-profile-stage-"));
  const root = join(parent, "new");
  try {
    const services = createTestServiceStorage();
    await services.transaction("wire", ["partials"], "readwrite", (tx) =>
      tx.put("partials", "part", { blob: new Uint8Array([1, 2, 3]) }),
    );
    await services.transaction("web", ["kv"], "readwrite", (tx) =>
      tx.put("kv", "image", { image: new Blob([new Uint8Array([4, 5])], { type: "image/png" }) }),
    );
    await services.transaction("web", ["kv"], "readwrite", (tx) =>
      tx.put("kv", "file", {
        file: new File([new Uint8Array([6])], "six.bin", { lastModified: 123 }),
      }),
    );
    const snapshot = await exportProfileStorage(sourceSettings(), services);
    await stageProfileStorage(snapshot, root);
    expect((await stat(root)).mode & 0o777).toBe(0o700);
    const receipt: unknown = JSON.parse(
      await readFile(join(root, "storage-import-receipt.json"), "utf8"),
    );
    expect(receipt).toMatchObject({
      section: "preferences-and-services",
      sha256: snapshot.sha256,
      settings: 1,
      rows: 3,
    });
    const nativeSettings = createNativeStorage(root);
    const nativeServices = createNativeServiceStorage(root);
    try {
      expect(nativeSettings.local.get("yore.theme")).toBe("dark");
      const row = (await nativeServices.transaction("wire", ["partials"], "readonly", (tx) =>
        tx.get("partials", "part"),
      )) as { blob: Uint8Array };
      expect([...row.blob]).toEqual([1, 2, 3]);
      const image = (await nativeServices.transaction("web", ["kv"], "readonly", (tx) =>
        tx.get("kv", "image"),
      )) as { image: Blob };
      expect(image.image.type).toBe("image/png");
      expect([...new Uint8Array(await image.image.arrayBuffer())]).toEqual([4, 5]);
      const file = (await nativeServices.transaction("web", ["kv"], "readonly", (tx) =>
        tx.get("kv", "file"),
      )) as { file: File };
      expect(file.file.name).toBe("six.bin");
      expect(file.file.lastModified).toBe(123);
      expect([...new Uint8Array(await file.file.arrayBuffer())]).toEqual([6]);
    } finally {
      await nativeServices.dispose();
      nativeSettings.dispose();
    }
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test("refuses an existing profile and leaves its files untouched", async () => {
  const parent = await mkdtemp(join(tmpdir(), "yore-profile-stage-"));
  const root = join(parent, "existing");
  await mkdir(root);
  await writeFile(join(root, "keep"), "original");
  try {
    const snapshot = await exportProfileStorage(sourceSettings(), createTestServiceStorage());
    {
      expect(stageProfileStorage(snapshot, root)).rejects.toThrow();
      await Promise.resolve();
    }
    expect(await readFile(join(root, "keep"), "utf8")).toBe("original");
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});
