import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../sdk/system/files/internal/native-vfs.ts";
import { applicationVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { duplicateFile, renameFile } from "./file-operations.ts";

test("Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-filer-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  const files = applicationVfs(owner);
  try {
    await owner.init();
    const first = await files.write("/Home/Documents/one.bin", {
      type: "file",
      blob: new Blob([new Uint8Array([0, 255, 128, 3])]),
      forks: { rsrc: new Blob(["fork"]) },
    });
    const second = await files.write("/Home/Documents/two.bin", { type: "file", body: "keep" });
    await files.checkpointById(second.id!, { label: "Keep history" });
    const history = await files.listVersionsById(second.id!);
    await expect(renameFile(first.id!, "two.bin", files)).rejects.toThrow("EEXIST");
    expect((await files.readById(second.id!)).body).toBe("keep");
    expect(await files.listVersionsById(second.id!)).toEqual(history);
    for (const name of ["../escape", ".", "..", "", "a\0b"])
      await expect(renameFile(first.id!, name, files)).rejects.toThrow();
    await renameFile(first.id!, "renamed.bin", files);
    expect(await files.pathFor(first.id!)).toBe("/Home/Documents/renamed.bin");
    await Promise.all([
      duplicateFile("/Home/Documents/renamed.bin", files),
      duplicateFile("/Home/Documents/renamed.bin", files),
    ]);
    const duplicate = await files.read("/Home/Documents/renamed copy.bin");
    expect(duplicate.id).not.toBe(first.id);
    expect(await files.stat("/Home/Documents/renamed copy (2).bin")).not.toBeNull();
    expect(new Uint8Array(await (duplicate.blob as Blob).arrayBuffer())).toEqual(
      new Uint8Array([0, 255, 128, 3]),
    );
    expect(await (duplicate.forks!.rsrc as Blob).text()).toBe("fork");
    const trash = await files.moveToTrash("/Home/Documents/renamed.bin");
    expect((await files.stat(trash))?.id).toBe(first.id);
    await files.write("/Home/Documents/renamed.bin", { type: "file", body: "new occupant" });
    const restored = await files.restoreFromTrash(trash);
    expect(restored).toBe("/Home/Documents/renamed (2).bin");
    expect((await files.stat(restored))?.id).toBe(first.id);
    expect((await files.read("/Home/Documents/renamed.bin")).body).toBe("new occupant");
    await owner.dispose();
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `
      import { createNativeVfs } from ${JSON.stringify(new URL("../../sdk/system/files/internal/native-vfs.ts", import.meta.url).pathname)};
      const owner = createNativeVfs({ rootDirectory: ${JSON.stringify(root)}, catalog: {} });
      try {
        await owner.init();
        const restored = await owner.read(${JSON.stringify(restored)});
        const copy = await owner.read("/Home/Documents/renamed copy.bin");
        console.log(JSON.stringify({ id: restored.id, bytes: [...new Uint8Array(await copy.blob.arrayBuffer())], fork: await copy.forks.rsrc.text() }));
      } finally { await owner.dispose(); }
    `,
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [exit, output, error] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ exit, error }).toEqual({ exit: 0, error: "" });
    expect(JSON.parse(output)).toEqual({ id: first.id, bytes: [0, 255, 128, 3], fork: "fork" });
  } finally {
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});
