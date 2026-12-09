import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeHostDirectory, writeNativeHostMountStore } from "./host-directory.ts";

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

test("native host directory enforces root confinement and supports CRUD", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "yore-native-host-dir-"));
  const profile = join(scratch, "profile");
  const folder = join(scratch, "Documents");
  const outside = join(scratch, "secret.txt");
  try {
    await mkdir(profile);
    await mkdir(folder);
    await writeFile(outside, "top-secret");
    await symlink(outside, join(folder, "escape-link.txt"));

    const host = createNativeHostDirectory(profile, {
      pickFolder: () => Promise.resolve(folder),
    });
    expect(host.canPickHostDirectory()).toBe(true);
    const grant = await host.pickHostDirectory();
    expect(grant).not.toBeNull();
    if (!grant) return;

    await host.rememberHostDirectory(grant);
    expect((await host.rememberedHostDirectories()).length).toBe(1);

    await host.operations.mkdir(grant, "/notes");
    await host.operations.write(grant, "/notes/hello.txt", new Blob(["hi yore"]));
    expect(await (await host.operations.readBlob(grant, "/notes/hello.txt")).text()).toBe(
      "hi yore",
    );
    await host.operations.patch(grant, "/notes/hello.txt", new Blob(["updated"]));
    expect(await (await host.operations.readBlob(grant, "/notes/hello.txt")).text()).toBe(
      "updated",
    );
    await host.operations.move(grant, "/notes/hello.txt", "/notes/renamed.txt");
    expect(await host.operations.stat(grant, "/notes/hello.txt")).toBeNull();
    expect((await host.operations.stat(grant, "/notes/renamed.txt"))?.kind).toBe("file");

    // Traversal and symlink escapes must be blocked and hidden from listings
    const rootListing = await host.operations.list(grant, "/");
    expect(rootListing.map((node) => node.name)).toEqual(["notes"]);
    await expectRejects(host.operations.readBlob(grant, "/../secret.txt"), "escapes");
    await expectRejects(host.operations.readBlob(grant, "/escape-link.txt"), "escapes");
    await expectRejects(
      host.operations.write(grant, "/escape-link.txt", new Blob(["overwrite"])),
      "escapes",
    );
    expect(await readFile(outside, "utf8")).toBe("top-secret");

    await host.operations.remove(grant, "/notes/renamed.txt");
    expect(await host.operations.stat(grant, "/notes/renamed.txt")).toBeNull();
    await host.forgetHostDirectory(grant);
    expect(await host.rememberedHostDirectories()).toEqual([]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test("pending browser folder grants can be reauthorized or dismissed cleanly", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "yore-native-reauth-"));
  const profile = join(scratch, "profile");
  const docs = join(scratch, "Documents");
  const badFile = join(scratch, "not-a-dir.txt");
  try {
    await mkdir(profile);
    await mkdir(docs);
    await writeFile(badFile, "file");
    await writeNativeHostMountStore(profile, {
      schema: 1,
      grants: [
        { key: "k-docs", name: "Documents", status: "pending-reauthorization", importedAt: 100 },
        { key: "k-old", name: "OldDrive", status: "pending-reauthorization", importedAt: 100 },
      ],
    });

    const host = createNativeHostDirectory(profile, {
      pickFolder: () => Promise.resolve(docs),
      now: () => 500,
    });
    expect((await host.pendingReauthorizations()).map((row) => row.key)).toEqual([
      "k-docs",
      "k-old",
    ]);
    expect(await host.rememberedHostDirectories()).toEqual([]);

    // Non-directory path must fail without modifying pending state
    await expectRejects(host.reauthorizePending("k-docs", badFile), "not a directory");
    expect((await host.pendingReauthorizations()).length).toBe(2);

    // Reauthorize via picker preserves original key and becomes remembered
    const granted = await host.reauthorizePending("k-docs");
    expect(granted).not.toBeNull();
    if (!granted) return;
    expect(host.hostDirectoryKey(granted)).toBe("k-docs");
    expect(host.hostDirectoryName(granted)).toBe("Documents");
    expect((await host.rememberedHostDirectories()).length).toBe(1);
    expect((await host.pendingReauthorizations()).map((row) => row.key)).toEqual(["k-old"]);

    // Dismiss removes from pending without granting access
    await host.dismissPending("k-old");
    expect(await host.pendingReauthorizations()).toEqual([]);
    expect((await host.authorizedMounts()).map((row) => row.key)).toEqual(["k-docs"]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
