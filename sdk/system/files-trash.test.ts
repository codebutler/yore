import { expect, test } from "bun:test";

// The Trash is a named folder: a program finds it with folder("trash"), and
// the public files module exports no path constant for it.
test("Move to Trash and Restore through the public API land in folder('trash')", async () => {
  // Isolate public-module imports from other suites' browser module mocks.
  const root = new URL("../", import.meta.url).pathname;
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = ${JSON.stringify(root)};
const { bindFileSystem } = await import(root + "system/files/internal/files-binding.ts");
const { createNativeVfs } = await import(root + "system/apps/internal/native-app-vfs.ts");
const { applicationVfs } = await import(root + "system/files/internal/vfs-instance.ts");
const files = await import(root + "system/files.ts");
assert.equal("TRASH" in files, false, "files.ts must not export a TRASH path");
const directory = await mkdtemp(join(tmpdir(), "yore-files-trash-"));
const owner = createNativeVfs({ rootDirectory: directory, catalog: {} });
let release = () => {};
try {
  await owner.init();
  release = bindFileSystem({ ...applicationVfs(owner), invalidate: owner.invalidate });
  const documents = files.folder("documents");
  const trash = files.folder("trash");
  const original = documents + "/a.txt";
  const written = await files.writeText(original, "hello");
  const inTrash = await files.moveToTrash(original);
  assert.equal(inTrash, trash + "/a.txt");
  assert.equal((await files.stat(inTrash))?.id, written.id);
  assert.equal(await files.stat(original), null);
  assert.equal(await files.moveToTrash(inTrash), inTrash, "it is there already");
  const restored = await files.restoreFromTrash(inTrash);
  assert.equal(restored, original);
  assert.equal(await files.readText(original), "hello");
  assert.equal(await files.stat(inTrash), null);
} finally {
  release();
  await owner.dispose();
  await rm(directory, { recursive: true, force: true });
}
`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
});
