import { expect, spyOn, test } from "bun:test";
import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import * as apps from "../../sdk/system/apps.ts";
import * as registry from "../../sdk/system/packages/internal/registry.ts";
import { ensurePackage, install, packages, remove } from "../../sdk/system/packages.ts";
import { packageRowStatus, removalMessage } from "./status.ts";

test("a second remote image drives the package service and Settings from its own row", async () => {
  let cached = false;
  const row: registry.PackageEntry = {
    pkgId: "test-image",
    kind: "remote-image",
    title: "Test image",
    alone: true,
    bytes: 0,
    version: "seed",
    resolve: () =>
      fixturePromise(() => ({ version: "v2", bytes: 512, url: "/test-image", sha256: "" })),
    status: (version) =>
      fixturePromise(() => {
        expect(version).toBe("v2");
        return cached
          ? { state: "current", rec: { pkgVersion: version } }
          : { state: "missing", rec: null };
      }),
    makeOffline: () =>
      fixturePromise(() => {
        cached = true;
      }),
    remove: () =>
      fixturePromise(() => {
        cached = false;
      }),
    removalNote: "This deletes the test image.",
  };
  const owner = spyOn(apps, "ownerOfPackage").mockReturnValue(null);
  const list = spyOn(registry, "listPackages").mockReturnValue([row]);
  const get = spyOn(registry, "getPackage").mockImplementation((id) => {
    expect(id).toBe(row.pkgId);
    return row;
  });
  async function info() {
    const [pkg] = await packages();
    if (!pkg) throw new Error("missing test row");
    return pkg;
  }
  try {
    expect(packageRowStatus(await info()).actions).toEqual(["Make available offline"]);
    expect(await install(row.pkgId)).toBe(true);
    const current = await info();
    expect(current.installedVersion).toBe("v2");
    expect(packageRowStatus(current).actions).toEqual(["Remove"]);
    expect(removalMessage(current)).toBe("Remove Test image? This deletes the test image.");
    expect(await remove(row.pkgId)).toBe(true);
    expect((await info()).state).toBe("missing");
    expect(await ensurePackage(row.pkgId)).toBeNull();
    expect(cached).toBe(true);
  } finally {
    owner.mockRestore();
    get.mockRestore();
    list.mockRestore();
  }
});
