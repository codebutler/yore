import { expect, test } from "bun:test";

test("notes are files in Documents: saved, listed, checked off, edited and deleted", async () => {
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
const notes = await import(root + "system/design-notes.ts");
const directory = await mkdtemp(join(tmpdir(), "yore-design-notes-"));
const owner = createNativeVfs({ rootDirectory: directory, catalog: {} });
let release = () => {};
try {
  await owner.init();
  release = bindFileSystem({ ...applicationVfs(owner), invalidate: owner.invalidate });
  assert.deepEqual(await notes.designNotes(), []);
  const facts = {
    text: "Too close", done: false, app: "text", window: "Notes",
    target: { kind: "control", x: 1, y: 2, width: 3, height: 4 },
    control: "Button", path: [{ type: "Button" }],
    screen: { width: 1280, height: 800, scale: 1 },
    theme: "light", renderer: "dom", yore: "abc",
  };
  const png = new Uint8Array([137, 80, 78, 71]);
  const first = await notes.saveDesignNote({ ...facts, time: "2026-12-24T10:00:00.000Z" }, png);
  const twin = await notes.saveDesignNote({ ...facts, time: "2026-12-24T10:00:00.000Z" }, png);
  const bare = await notes.saveDesignNote(
    { ...facts, time: "2026-12-24T11:00:00.000Z", noPicture: "No." }, null);
  assert.equal(first.path.startsWith(files.folder("documents") + "/Design Notes/"), true);
  assert.notEqual(first.path, twin.path);
  assert.notEqual(first.picture, twin.picture);
  assert.equal((await files.readBlob(first.picture)).size, 4);
  let all = await notes.designNotes();
  assert.equal(all.length, 3);
  assert.equal(all[0].path, bare.path);
  assert.equal(all[0].picture, null);
  await notes.editDesignNote(first.path, { done: true });
  await notes.editDesignNote(first.path, { text: "Far too close" });
  const changed = (await notes.designNotes()).find((each) => each.path === first.path);
  assert.equal(changed.note.done, true);
  assert.equal(changed.note.text, "Far too close");
  assert.equal(changed.note.control, "Button");
  await notes.deleteDesignNote(changed);
  assert.equal(await files.stat(first.path), null);
  assert.equal(await files.stat(first.picture), null);
  assert.equal((await notes.designNotes()).length, 2);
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
