import { promiseFrom } from "../../sdk/std/promise.ts";
import { expect, test } from "bun:test";
import { inspectBrowserProfileOwners } from "./inspect-browser-profile.ts";

test("the inventory exposes owners that a VFS and settings transfer would otherwise miss", async () => {
  const inventory = await inspectBrowserProfileOwners({
    indexedDB: {
      databases: () =>
        promiseFrom(() => [
          { name: "yore-vfs", version: 7 },
          { name: "yore-program-chirp", version: 1 },
          { name: "yore-chirp", version: 1 },
          { name: "yore-host-mounts", version: 1 },
          { name: "yore-linux-disk-v86", version: 1 },
          { name: "yore-ndk-cache", version: 180 },
          { name: "new-program-private", version: 1 },
        ]),
    },
    caches: { keys: () => promiseFrom(() => ["yore-media-local-v1", "webllm/model"]) },
    localStorage: { length: 4 },
  });

  expect(inventory.localSettingCount).toBe(4);
  expect(inventory.owners.find((row) => row.name === "yore-vfs")?.state).toBe("section-available");
  expect(inventory.owners.find((row) => row.name === "yore-chirp")?.state).toBe(
    "legacy-copy-check",
  );
  expect(inventory.owners.find((row) => row.name === "yore-host-mounts")?.state).toBe(
    "reauthorization-required",
  );
  expect(inventory.owners.find((row) => row.name === "yore-linux-disk-v86")?.state).toBe(
    "transfer-required",
  );
  expect(inventory.owners.find((row) => row.name === "yore-ndk-cache")?.state).toBe(
    "transfer-required",
  );
  expect(inventory.uncovered.map((row) => row.name)).toEqual([
    "webllm/model",
    "yore-media-local-v1",
    "new-program-private",
    "yore-chirp",
    "yore-host-mounts",
    "yore-linux-disk-v86",
    "yore-ndk-cache",
  ]);
});

test("missing enumeration or an unnamed database refuses a completeness claim", async () => {
  {
    expect(inspectBrowserProfileOwners({ localStorage: { length: 0 } })).rejects.toThrow(
      "cannot be enumerated",
    );
    await Promise.resolve();
  }
  {
    expect(
      inspectBrowserProfileOwners({
        indexedDB: { databases: () => promiseFrom(() => [{ version: 1 }]) },
        caches: { keys: () => promiseFrom(() => []) },
        localStorage: { length: 0 },
      }),
    ).rejects.toThrow("has no name");
    await Promise.resolve();
  }
});
