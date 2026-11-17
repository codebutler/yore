import assert from "node:assert/strict";
import { expect, test } from "bun:test";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../sdk/system/apps/internal/native-app-vfs.ts";
import { bindFileSystem } from "../../sdk/system/files/internal/files-binding.ts";
import { applicationVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import {
  recordForFile,
  beginExternalDropImports,
  importExternalDropFilesInto,
  importDropFilesInto,
  importOutsideDrop,
} from "./external-drop.ts";
import { buildMacBinary } from "../../sdk/system/files/internal/plugins/classic-mac/macbinary.ts";
import { beginMagicSnifferSession } from "../../sdk/system/files/internal/magic.ts";
import {
  ALIAS_EXPORT_REFUSAL,
  beginFileExports,
  prepareFileDragSnapshot,
} from "../../sdk/system/files/internal/file-transfer.ts";

test("shared import preserves folders, collisions and exact bytes; batch export captures the whole selection", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-directory-import-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  const files = applicationVfs(owner);
  await owner.init();
  const unbind = bindFileSystem({ ...files, invalidate: owner.invalidate });
  const closeExports = beginFileExports();
  const closeImports = beginExternalDropImports();
  const closeMagic = beginMagicSnifferSession();
  try {
    await files.mkdir("/Home/Documents/Folder");
    const bytes = new Uint8Array([0, 255, 128, 3]);
    const paths = await importExternalDropFilesInto(
      [
        {
          name: "Folder",
          children: [
            { name: "空", children: [] },
            { name: "é.bin", mime: "application/octet-stream", bytes },
            { name: "empty", mime: "application/octet-stream", bytes: new Uint8Array() },
          ],
        },
      ],
      "/Home/Documents",
    );
    expect(paths).toEqual(["/Home/Documents/Folder (2)"]);
    const folder = paths[0];
    if (folder === undefined) throw new Error("Imported folder path is missing");
    expect(await files.list(folder + "/空")).toEqual([]);
    const copy = await files.readBlob(folder + "/é.bin");
    expect(new Uint8Array(await copy.arrayBuffer())).toEqual(bytes);
    const exported = await prepareFileDragSnapshot([folder + "/é.bin", folder + "/empty"]);
    assert(exported && "files" in exported, "the valid file selection produces an export snapshot");
    expect(exported.files.map((file) => file.name)).toEqual(["é.bin", "empty"]);
    expect("bytes" in exported.files[0] ? exported.files[0].bytes : null).toEqual(bytes);
    expect("bytes" in exported.files[1] ? exported.files[1].bytes.length : null).toBe(0);
    expect(exported.download.mime).toBe("application/zip");
    // An alias anywhere in the selection, or inside a selected folder,
    // refuses the whole export instead of shipping part of it.
    await files.mkAlias(folder + "/link", folder + "/é.bin");
    expect(await prepareFileDragSnapshot([folder + "/é.bin", folder + "/link"])).toEqual({
      refused: ALIAS_EXPORT_REFUSAL,
    });
    expect(await prepareFileDragSnapshot([folder])).toEqual({ refused: ALIAS_EXPORT_REFUSAL });
    expect(
      (await files.list("/Home/Documents")).some((entry) => entry.name?.startsWith(".import-")),
    ).toBe(false);
  } finally {
    await closeExports();
    await closeImports();
    await closeMagic();
    unbind();
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});

test("import captures its filesystem before file IO and disposal waits for the acquired import", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-import-owner-"));
  await mkdir(join(root, "first"));
  await mkdir(join(root, "second"));
  const first = createNativeVfs({ rootDirectory: join(root, "first"), catalog: {} });
  const second = createNativeVfs({ rootDirectory: join(root, "second"), catalog: {} });
  await first.init();
  await second.init();
  const files = applicationVfs(first);
  let unbind = bindFileSystem({ ...files, invalidate: first.invalidate });
  const closeImports = beginExternalDropImports();
  const closeMagic = beginMagicSnifferSession();
  try {
    let finish!: (bytes: ArrayBuffer) => void;
    const file = new File([""], "owned");
    file.arrayBuffer = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const pending = importDropFilesInto([file], "/Home/Documents");
    let closed = false;
    const closing = closeImports().then(() => {
      closed = true;
    });
    unbind();
    unbind = bindFileSystem({ ...applicationVfs(second), invalidate: second.invalidate });
    await Promise.resolve();
    expect(closed).toBe(false);
    finish(new Uint8Array([0, 255]).buffer);
    await pending;
    await closing;
    expect(await first.stat("/Home/Documents/owned")).not.toBeNull();
    expect(await second.stat("/Home/Documents/owned")).toBeNull();
  } finally {
    await closeImports();
    await closeMagic();
    unbind();
    await first.dispose();
    await second.dispose();
    await rm(root, { recursive: true });
  }
});

test("files dropped after the desktop has ended are reported, not silently dropped", async () => {
  const close = beginExternalDropImports();
  await close();
  const warnings: unknown[][] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    const paths = await importOutsideDrop([{ name: "late.txt", children: [] }]);
    expect(paths).toEqual([]);
  } finally {
    console.warn = warn;
  }
  expect(warnings.map((args) => args.join(" ")).join("\n")).toContain(
    "the desktop has ended: 1 dropped file was not imported",
  );
});

test("unknown imports omit kind and persist structured glyphs; MacBinary imports retain both forks", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-import-records-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  const files = applicationVfs(owner);
  await owner.init();
  const unbind = bindFileSystem({ ...files, invalidate: owner.invalidate });
  const closeImports = beginExternalDropImports();
  const closeMagic = beginMagicSnifferSession();
  try {
    const unknown = await recordForFile(new File([], "unknown"));
    expect(unknown.record).not.toHaveProperty("kind");
    expect(unknown.record.icon).toEqual({ base: "px-file" });
    const mac = buildMacBinary({
      name: "Mac App",
      type: "APPL",
      creator: "TEST",
      finderFlags: 0,
      data: new Uint8Array([1, 2, 3]),
      rsrc: new Uint8Array([4, 5, 6]),
    });
    const paths = await importDropFilesInto(
      [new File([], "unknown"), new File([mac], "Mac App.bin")],
      "/Home/Documents",
    );
    expect(paths).toEqual(["/Home/Documents/unknown", "/Home/Documents/Mac App"]);
    const unknownPath = paths[0];
    const macPath = paths[1];
    if (unknownPath === undefined || macPath === undefined)
      throw new Error("Imported paths are missing");
    const unknownEntry = await files.stat(unknownPath);
    expect(unknownEntry?.kind).toBeUndefined();
    expect(unknownEntry?.icon).toEqual({ base: "px-file" });
    const macEntry = await files.stat(macPath);
    expect(macEntry?.kind).toBeUndefined();
    expect(macEntry?.icon).toEqual({ base: "px-apple" });
    expect(macEntry?.macType).toBe("APPL");
    const macBlob = await files.readBlob(macPath);
    expect(new Uint8Array(await macBlob.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    const resourceFork = await files.readFork(macPath, "rsrc");
    if (!resourceFork) throw new Error("Imported Mac application resource fork is missing");
    expect(new Uint8Array(await resourceFork.arrayBuffer())).toEqual(new Uint8Array([4, 5, 6]));
  } finally {
    await closeImports();
    await closeMagic();
    unbind();
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});
