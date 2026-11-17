import { writeImportedRecord } from "../import.ts";
import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as files from "../../files.ts";
import { bindFileSystem } from "./files-binding.ts";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { applicationVfs } from "./vfs-instance.ts";

test("the existing public file policy reads and writes the bound real native VFS", async () => {
  const instance = createNativeVfs({
    rootDirectory: await mkdtemp(join(tmpdir(), "yore-public-vfs-")),
    catalog: {},
  });
  await instance.init();
  const host = { ...applicationVfs(instance), invalidate: instance.invalidate };
  const release = bindFileSystem(host);
  try {
    expect(() => bindFileSystem(host)).toThrow("already bound");
    const events: string[] = [];
    const watch = files.watch("/Home/Documents", (event) => {
      events.push(event.path);
    });
    await files.writeText("/Home/Documents/shared.txt", "same API");
    expect(await files.readText("/Home/Documents/shared.txt")).toBe("same API");
    expect(await instance.stat("/Home/Documents/shared.txt")).not.toBeNull();
    expect(events).toContain("/Home/Documents/shared.txt");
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
    release();
    const second = bindFileSystem(host);
    release();
    try {
      expect(await files.exists("/Home/Documents/shared.txt")).toBe(true);
    } finally {
      second();
    }
    {
      expect(files.stat("/Home/Documents/shared.txt")).rejects.toThrow("not bound");
      await Promise.resolve();
    }
  } finally {
    release();
    await instance.dispose();
  }
});
