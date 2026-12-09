import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readNativeHostMountStore } from "./host-directory.ts";
import { stageHostMountGrants } from "./stage-host-mounts.ts";

async function expectRejects(promise: Promise<unknown>, match?: string): Promise<void> {
  let caught: unknown = null;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  if (match) expect((caught as Error).message).toContain(match);
}

test("stages reauthorized, deferred, and dismissed browser folder grants with read-back checks", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "yore-stage-host-mounts-"));
  const docs = join(scratch, "Documents");
  try {
    await mkdir(docs);
    const inventory = {
      schema: 1 as const,
      owner: "yore-host-mounts" as const,
      grants: [
        { key: "k-docs", name: "Documents" },
        { key: "k-proj", name: "Projects" },
        { key: "k-old", name: "OldDrive" },
      ],
    };

    // Default refuses unresolved grants
    await expectRejects(
      stageHostMountGrants(true, inventory, join(scratch, "default")),
      "native reauthorization: Documents, Projects, OldDrive",
    );

    // Unknown key in policy is refused
    await expectRejects(
      stageHostMountGrants(true, inventory, join(scratch, "bad-key"), {
        "k-docs": { action: "reauthorize", path: docs },
        "k-unknown": { action: "dismiss" },
      }),
      "unknown grant key: k-unknown",
    );

    // Mixed explicit decisions succeed and persist cleanly
    const stage = join(scratch, "mixed");
    const receipt = await stageHostMountGrants(
      true,
      inventory,
      stage,
      {
        "k-docs": { action: "reauthorize", path: docs },
        "k-proj": { action: "defer" },
        "k-old": { action: "dismiss" },
      },
      1234,
    );
    expect(receipt).toMatchObject({
      status: "pending-reauthorization",
      authorizedCount: 1,
      pendingCount: 1,
      dismissedCount: 1,
    });
    const store = await readNativeHostMountStore(stage);
    expect(store.grants).toHaveLength(3);
    expect(store.grants[0]).toMatchObject({ key: "k-docs", status: "authorized" });
    expect(store.grants[1]).toMatchObject({ key: "k-proj", status: "pending-reauthorization" });
    expect(store.grants[2]).toMatchObject({ key: "k-old", status: "dismissed" });

    // Defer-all stages every grant as pending-reauthorization
    const deferred = join(scratch, "deferred");
    const deferredReceipt = await stageHostMountGrants(
      true,
      inventory,
      deferred,
      "defer-all",
      1234,
    );
    expect(deferredReceipt).toMatchObject({
      status: "pending-reauthorization",
      authorizedCount: 0,
      pendingCount: 3,
      dismissedCount: 0,
    });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
