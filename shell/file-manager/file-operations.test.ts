import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { applicationVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { duplicateFile, failureText, renameFile } from "./file-operations.ts";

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
    await files.checkpointById(
      requiredFixtureValue(
        second.id,
        "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires second.id",
      ),
      { label: "Keep history" },
    );
    const history = await files.listVersionsById(
      requiredFixtureValue(
        second.id,
        "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires second.id",
      ),
    );
    expect(
      renameFile(
        requiredFixtureValue(
          first.id,
          "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires first.id",
        ),
        "two.bin",
        files,
      ),
    ).rejects.toThrow("EEXIST");
    await Promise.resolve();
    expect(
      (
        await files.readById(
          requiredFixtureValue(
            second.id,
            "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires second.id",
          ),
        )
      ).body,
    ).toBe("keep");
    expect(
      await files.listVersionsById(
        requiredFixtureValue(
          second.id,
          "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires second.id",
        ),
      ),
    ).toEqual(history);
    for (const name of ["../escape", ".", "..", "", "a\0b"])
      expect(
        renameFile(
          requiredFixtureValue(
            first.id,
            "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires first.id",
          ),
          name,
          files,
        ),
      ).rejects.toThrow();
    await Promise.resolve();
    await renameFile(
      requiredFixtureValue(
        first.id,
        "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires first.id",
      ),
      "renamed.bin",
      files,
    );
    expect(
      await files.pathFor(
        requiredFixtureValue(
          first.id,
          "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires first.id",
        ),
      ),
    ).toBe("/Home/Documents/renamed.bin");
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
    expect(
      await (
        requiredFixtureValue(
          duplicate.forks,
          "Filer rename protects collisions and duplicate/trash/restore preserve exact bytes and IDs requires duplicate.forks",
        ).rsrc as Blob
      ).text(),
    ).toBe("fork");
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
      import { createNativeVfs } from ${JSON.stringify(new URL("../../sdk/system/apps/internal/native-app-vfs.ts", import.meta.url).pathname)};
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

test("folder duplication preserves nested bytes, forks, aliases and empty folders with new identities", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-folder-copy-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  const files = applicationVfs(owner);
  try {
    await owner.init();
    await files.mkdir("/Home/Documents/Project.v1", { icon: "px-folder" });
    await files.mkdir("/Home/Documents/Project.v1/empty");
    const source = await files.write("/Home/Documents/Project.v1/é.bin", {
      type: "file",
      blob: new Blob([new Uint8Array([0, 255, 1])]),
      forks: { rsrc: new Blob(["resource"]) },
    });
    await files.write("/Home/Documents/Project.v1/link", {
      type: "alias",
      target: "/Home/Documents/Project.v1",
    });
    expect(files.copy("/", "/Home/Documents/root copy")).rejects.toThrow("itself");
    await Promise.resolve();
    await duplicateFile("/Home/Documents/Project.v1", files);
    const copied = await files.read("/Home/Documents/Project.v1 copy/é.bin");
    expect(copied.id).not.toBe(source.id);
    expect(new Uint8Array(await (copied.blob as Blob).arrayBuffer())).toEqual(
      new Uint8Array([0, 255, 1]),
    );
    expect(
      await (
        requiredFixtureValue(
          copied.forks,
          "folder duplication preserves nested bytes, forks, aliases and empty folders with new identities requires copied.forks",
        ).rsrc as Blob
      ).text(),
    ).toBe("resource");
    expect(await files.list("/Home/Documents/Project.v1 copy/empty")).toEqual([]);
    expect((await files.read("/Home/Documents/Project.v1 copy/link")).target).toBe(
      "/Home/Documents/Project.v1",
    );
    expect(
      files.copy("/Home/Documents/Project.v1", "/Home/Documents/Project.v1/sub"),
    ).rejects.toThrow("itself");
    await Promise.resolve();
    expect(
      files.copy("/Home/Documents/Project.v1", "/Home/Documents/Project.v1 copy"),
    ).rejects.toThrow("exists");
    await Promise.resolve();
    expect(
      (await files.list("/Home/Documents")).some((entry) => entry.name?.startsWith(".copy-")),
    ).toBe(false);
  } finally {
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});

test("a collision created during duplicate preparation survives, and the unpublished copy is removed", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-copy-collision-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  const files = applicationVfs(owner);
  try {
    await owner.init();
    await files.write("/Home/Documents/a", { type: "txt", body: "source" });
    expect(
      duplicateFile("/Home/Documents/a", {
        ...files,
        async uniqueName(parent, name) {
          await files.write(`${parent}/${name}`, { type: "txt", body: "concurrent creation" });
          return name;
        },
      }),
    ).rejects.toThrow("EEXIST");
    await Promise.resolve();
    expect((await files.read("/Home/Documents/a copy")).body).toBe("concurrent creation");
    expect(
      (await files.list("/Home/Documents")).some((entry) => entry.name?.startsWith(".duplicate-")),
    ).toBe(false);
  } finally {
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});

test("a failed child read removes the incomplete directory without changing the source", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-copy-failure-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  const files = applicationVfs(owner);
  try {
    await owner.init();
    await files.mkdir("/Home/Documents/source");
    await files.write("/Home/Documents/source/first", { type: "txt", body: "keep" });
    await files.write("/Home/Documents/source/unreadable", {
      type: "file",
      file: "invalid-file-source",
    });
    expect(files.copy("/Home/Documents/source", "/Home/Documents/copied")).rejects.toThrow();
    await Promise.resolve();
    expect(await files.stat("/Home/Documents/copied")).toBeNull();
    expect((await files.read("/Home/Documents/source/first")).body).toBe("keep");
    expect(
      (await files.list("/Home/Documents")).some((entry) => entry.name?.startsWith(".copy-")),
    ).toBe(false);
  } finally {
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});

test("the system's own errors are said in words, and others keep theirs", () => {
  const away = "EHOSTUNREACH: host is unreachable, read";
  expect(failureText(new Error(away))).toBe(
    "The other computer isn’t responding. Try again when it is back.",
  );
  expect(failureText(new Error("Choose another name."))).toBe("Choose another name.");
  expect(failureText(new Error("EXYZ: what is this"))).toBe("EXYZ: what is this");
});
