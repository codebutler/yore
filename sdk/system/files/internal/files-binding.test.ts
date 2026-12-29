import { writeImportedRecord } from "../import.ts";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as files from "../../files.ts";
import { rejection } from "../../../std/testing/promise.ts";
import {
  bindFileSystem,
  checkMayGive,
  checkMayOpen,
  type FileSystemHost,
} from "./files-binding.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { applicationVfs } from "./vfs-instance.ts";
import { createRealFileSystem } from "./real-file-system.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";

interface Backend {
  readonly name: string;
  /** A host to bind, and how to dispose of what it made. */
  make(): Promise<{ host: FileSystemHost; dispose(): Promise<void> }>;
}

const BACKENDS: Backend[] = [
  {
    name: "the Yore VFS",
    async make() {
      const instance = createNativeVfs({
        rootDirectory: await mkdtemp(join(tmpdir(), "yore-public-vfs-")),
        catalog: {},
      });
      await instance.init();
      return {
        host: { ...applicationVfs(instance), invalidate: instance.invalidate },
        dispose: () => instance.dispose(),
      };
    },
  },
  {
    name: "real files",
    async make() {
      const home = await realpath(await mkdtemp(join(tmpdir(), "yore-public-real-")));
      await mkdir(join(home, "Documents"));
      const ops = {
        ...bunRealFileOperations(() => Promise.resolve(null)),
        homeDirectory: () => home,
      };
      return {
        host: createRealFileSystem({
          ops,
          appDataRoot: join(home, "Library/Yore"),
          closed: { yore: [] },
        }),
        dispose: () => rm(home, { recursive: true, force: true }),
      };
    },
  },
];

for (const backend of BACKENDS) {
  test(`the public file policy reads and writes the bound filesystem: ${backend.name}`, async () => {
    const made = await backend.make();
    const host = made.host;
    const release = bindFileSystem(host);
    try {
      expect(() => bindFileSystem(host)).toThrow("already bound");
      const docs = files.folder("documents");
      const path = `${docs}/shared.txt`;
      const events: string[] = [];
      const watch = files.watch(docs, (event) => {
        events.push(event.path);
      });
      await files.writeText(path, "same API");
      expect(await files.readText(path)).toBe("same API");
      expect(await files.stat(path)).not.toBeNull();
      expect(events).toContain(path);
      watch.cancel();
      release();
      const second = bindFileSystem(host);
      release();
      try {
        expect(await files.exists(path)).toBe(true);
      } finally {
        second();
      }
      expect(files.stat(path)).rejects.toThrow("not bound");
      await Promise.resolve();
    } finally {
      release();
      await made.dispose();
    }
  });
}

test("the Yore VFS keeps imported records' forks and file sessions", async () => {
  const instance = createNativeVfs({
    rootDirectory: await mkdtemp(join(tmpdir(), "yore-public-vfs-")),
    catalog: {},
  });
  await instance.init();
  const host = { ...applicationVfs(instance), invalidate: instance.invalidate };
  const release = bindFileSystem(host);
  try {
    const events: string[] = [];
    const watch = files.watch("/Home/Documents", (event) => {
      events.push(event.path);
    });
    await files.writeText("/Home/Documents/shared.txt", "same API");
    const imported = await writeImportedRecord("/Home/Documents/imported.bin", {
      type: "file",
      kind: null,
      icon: "px-file",
      blob: new Blob(["native payload"]),
      forks: { rsrc: new Blob(["resource fork"]) },
      macType: "BINA",
      macCreator: "TEST",
      finderFlags: 0,
    });
    expect(imported).toMatchObject({
      kind: null,
      macType: "BINA",
      macCreator: "TEST",
      finderFlags: 0,
    });
    expect(await files.readText("/Home/Documents/imported.bin")).toBe("native payload");
    const raw = await instance.read("/Home/Documents/imported.bin");
    expect(raw.forks?.rsrc).toBeInstanceOf(Blob);
    expect(events).toContain("/Home/Documents/imported.bin");
    watch.cancel();
    const session = await files.beginSession("/Home/Documents/shared.txt");
    await files.writeText("/Home/Documents/shared.txt", "session write", { session: session.id });
    await session.end();
    expect(
      (await files.listSessions("/Home/Documents/shared.txt")).find((s) => s.sid === session.id)
        ?.endReason,
    ).toBe("close");
  } finally {
    release();
    await instance.dispose();
  }
});

test("a host over the computer's own files that judges none is refused, not passed", async () => {
  const real = {
    realPath: (path: string) => Promise.resolve(path),
  } as unknown as FileSystemHost;
  const release = bindFileSystem(real);
  try {
    for (const check of [checkMayOpen, checkMayGive])
      expect(await rejection(check("/home/me/Documents"))).toMatchObject({ code: "EACCES" });
  } finally {
    release();
  }
});
