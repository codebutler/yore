import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportDiskJournalTransfer } from "../../sdk/system/files/internal/disk-journal-transfer.ts";
import { createNativeDiskJournal } from "./disk-journal.ts";
import { stageDiskJournalTransfer } from "./stage-disk-journal-transfer.ts";

test("native staging verifies disk chunks and never replaces a prior profile", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "yore-linux-stage-"));
  const source = join(scratch, "linux.ndjson");
  const destination = join(scratch, "stage");
  const path = "/Home/Library/Linux/disks/vdb.journal/frame-00000001/chunk-00000000";
  try {
    const pieces: Uint8Array[] = [];
    for await (const part of exportDiskJournalTransfer(
      // oxlint-disable-next-line typescript/require-await -- The exporter contract requires an AsyncIterable; preserve asynchronous fixture delivery.
      (async function* () {
        yield { mode: "mmu" as const, path, blob: new Blob([new Uint8Array([1, 0, 255, 2])]) };
      })(),
    ))
      pieces.push(part);
    const valid = new Uint8Array(await new Blob(pieces).arrayBuffer());
    const damaged = new TextDecoder().decode(valid).replace("AQD/Ag==", "AQD/AA==");
    await writeFile(source, damaged);
    {
      expect(stageDiskJournalTransfer(source, destination)).rejects.toThrow(
        "digest or size differs",
      );
      await Promise.resolve();
    }
    expect(await Bun.file(destination).exists()).toBe(false);

    await writeFile(source, valid);
    await stageDiskJournalTransfer(source, destination);
    const journal = createNativeDiskJournal(destination);
    expect([
      ...new Uint8Array(
        await required(
          await journal.read("mmu", path),
          "scripts/native/stage-disk-journal-transfer.test.ts:33",
        ).arrayBuffer(),
      ),
    ]).toEqual([1, 0, 255, 2]);
    const receipt: unknown = JSON.parse(
      await readFile(join(destination, "linux-disk-import-receipt.json"), "utf8"),
    );
    expect(receipt).toMatchObject({ section: "linux-disk", count: 1 });
    {
      expect(stageDiskJournalTransfer(source, destination)).rejects.toThrow();
      await Promise.resolve();
    }
    expect(await journal.read("mmu", path)).toBeDefined();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
