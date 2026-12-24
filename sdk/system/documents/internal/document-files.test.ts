import { expect, test } from "bun:test";

test("public document drafts use the selected real filesystem without IndexedDB", async () => {
  // Isolate public-module imports from other suites' browser module mocks.
  const root = new URL("../../../", import.meta.url).pathname;
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = ${JSON.stringify(root)};
const { bindFileSystem, boundFileSystem } = await import(root + "system/files/internal/files-binding.ts");
const { createNativeVfs } = await import(root + "system/apps/internal/native-app-vfs.ts");
const { applicationVfs } = await import(root + "system/files/internal/vfs-instance.ts");
const { createDraft, restoreDrafts, nextDraftName, currentPath } = await import(root + "system/documents.ts");
const { consumeRestoredDocumentEdited } = await import(root + "system/documents/model.ts");
const { registerWindowSystemAdapter } = await import(root + "gui/internal/window-system-adapters.ts");
const { windowSystemDouble } = await import(root + "gui/internal/testing/window-system-double.ts");
assert.equal(typeof indexedDB, "undefined");
const directory = await mkdtemp(join(tmpdir(), "yore-document-files-"));
await Promise.all([mkdir(join(directory, "first")), mkdir(join(directory, "second"))]);
const first = createNativeVfs({ rootDirectory: join(directory, "first"), catalog: {} });
const second = createNativeVfs({ rootDirectory: join(directory, "second"), catalog: {} });
let release = () => {};
try {
  await Promise.all([first.init(), second.init()]);
  const firstHost = { ...applicationVfs(first), invalidate: first.invalidate, mark: "first" };
  const secondHost = { ...applicationVfs(second), invalidate: second.invalidate, mark: "second" };
  const opened = [];
  const config = { app: "text", appLabel: "Text", draftBody: { type: "txt", creator: "text", body: "" },
    open: path => { opened.push(path); } };
  release = bindFileSystem(firstHost);
  const firstBound = boundFileSystem();
  assert.equal(firstBound.mark, "first");
  assert.equal(await restoreDrafts(config), 0);
  const path = await createDraft(config);
  assert.equal(path, "/Home/Library/text/Drafts/Draft");
  assert.equal(await nextDraftName("text"), "Draft 2");
  const original = await first.read(path);
  assert.equal(original.body, "");
  const documentWindow = { instanceKey: () => original.id };
  const releaseWindow = registerWindowSystemAdapter(documentWindow, windowSystemDouble(documentWindow));
  try {
    assert.equal(await currentPath(documentWindow), path);
  } finally {
    releaseWindow();
  }
  await first.write(path, { type: "txt", creator: "text", body: "retained draft" });
  assert.equal(await restoreDrafts(config), 1);
  assert.deepEqual(opened, [path]);
  assert.equal(consumeRestoredDocumentEdited({ ...config, vfs: firstBound }, original.id), true);
  assert.equal(await second.stat(path), null);

  // Capture the selected instance once: even a binding replacement during
  // an awaited directory operation cannot redirect the rest of this draft.
  release();
  let replaced = false;
  const deferredHost = { ...firstHost, mkdir: async (...args) => {
    if (!replaced) {
      replaced = true;
      const oldRelease = release;
      oldRelease();
      release = bindFileSystem(secondHost);
      oldRelease();
    }
    return firstHost.mkdir(...args);
  } };
  release = bindFileSystem(deferredHost);
  assert.equal(await createDraft(config), path + " 2");
  assert.equal(boundFileSystem().mark, "second");
  assert.equal(await second.stat(path + " 2"), null);
  assert.equal(await nextDraftName("text"), "Draft");
  assert.equal(await restoreDrafts(config), 0);
  assert.equal(await createDraft(config), path);
  assert.equal((await second.read(path)).body, "");
  assert.equal((await first.read(path)).body, "retained draft");

  // Explicit instance overrides remain authoritative, including after the
  // public binding is released; presentation failures still propagate.
  assert.equal(await restoreDrafts({ ...config, vfs: firstHost }), 2);
  assert.equal(consumeRestoredDocumentEdited({ ...config, vfs: secondHost }, original.id), false);
  assert.equal(consumeRestoredDocumentEdited({ ...config, vfs: firstHost }, original.id), true);
  const unavailable = new Error("Document presentation unavailable");
  await assert.rejects(restoreDrafts({ ...config, open: () => { throw unavailable; } }),
    error => error === unavailable);
  release();
  await assert.rejects(createDraft(config), /filesystem is not bound/);
  await assert.rejects(restoreDrafts(config), /filesystem is not bound/);
  assert.equal(await createDraft({ ...config, vfs: firstHost }), path + " 3");
  await first.dispose();
  await assert.rejects(createDraft({ ...config, vfs: firstHost }), /disposed/);
  release = bindFileSystem(secondHost);
  assert.equal(await nextDraftName("text"), "Draft 2");
} finally {
  release();
  await Promise.all([first.dispose(), second.dispose()]);
  await rm(directory, { recursive: true, force: true });
}
`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
});
