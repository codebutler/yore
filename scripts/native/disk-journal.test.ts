import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeDiskJournal } from "./disk-journal.ts";

test("the native disk journal keeps chunks as files per mode", async () => {
  const profile = await mkdtemp(join(tmpdir(), "yore-disk-journal-"));
  try {
    const journal = createNativeDiskJournal(profile);
    const path = "/Home/Library/Linux/disks/vdb.journal/frame-00000001/chunk-00000000";
    await journal.write("mmu", [{ path, blob: new Blob([new Uint8Array([1, 2, 3])]) }]);
    expect([
      ...new Uint8Array(
        await required(
          await journal.read("mmu", path),
          "scripts/native/disk-journal.test.ts:13",
        ).arrayBuffer(),
      ),
    ]).toEqual([1, 2, 3]);
    expect(await journal.read("nommu", path)).toBeUndefined();
    expect(await readdir(join(profile, "linux-disk", "mmu"))).toEqual([encodeURIComponent(path)]);
    await journal.delete("mmu");
    expect(await journal.read("mmu", path)).toBeUndefined();
    {
      expect(journal.write("../x", [])).rejects.toThrow("not a name");
      await Promise.resolve();
    }
    {
      expect(
        journal.write("mmu", [
          { path, blob: new Blob(["first"]) },
          { path: "..", blob: new Blob(["bad"]) },
        ]),
      ).rejects.toThrow("path is not a name");
      await Promise.resolve();
    }
    expect(await journal.read("mmu", path)).toBeUndefined();
    {
      expect(journal.read("mmu", ".")).rejects.toThrow("path is not a name");
      await Promise.resolve();
    }
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
