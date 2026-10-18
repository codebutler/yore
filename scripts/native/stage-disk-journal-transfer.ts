#!/usr/bin/env bun
// Stage Linux disk chunks in a new native profile directory. This does not
// activate the profile; the VFS's frame manifests must be checked separately.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseDiskJournalTransfer } from "../../sdk/system/files/internal/disk-journal-transfer.ts";
import { createNativeDiskJournal } from "./disk-journal.ts";

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}

/** Refuse an existing destination and remove only a newly created stage on
 * failure. Readback verifies that the native filename mapping preserved every
 * chunk's bytes as well as the transfer stream's hash chain. */
export async function stageDiskJournalTransfer(
  sourceFile: string,
  outputDirectory: string,
): Promise<void> {
  const source = Bun.file(resolve(sourceFile));
  if (!(await source.exists())) throw new Error("Disk journal transfer file does not exist");
  const root = resolve(outputDirectory);
  await mkdir(root, { mode: 0o700 });
  const journal = createNativeDiskJournal(root);
  const failures: unknown[] = [];
  try {
    const stream = parseDiskJournalTransfer(source.stream());
    let receipt: { count: number; sha256: string };
    while (true) {
      const next = await stream.next();
      if (next.done) {
        receipt = next.value;
        break;
      }
      const { mode, path, blob } = next.value;
      await journal.write(mode, [{ path, blob }]);
      const staged = await journal.read(mode, path);
      if (
        !staged ||
        !equalBytes(
          new Uint8Array(await blob.arrayBuffer()),
          new Uint8Array(await staged.arrayBuffer()),
        )
      )
        throw new Error("Staged Linux disk chunk differs from its transfer");
    }
    await writeFile(
      join(root, "linux-disk-import-receipt.json"),
      JSON.stringify({ schema: 1, section: "linux-disk", ...receipt }) + "\n",
    );
  } catch (error) {
    failures.push(error);
  }
  try {
    await journal.close();
  } catch (error) {
    failures.push(error);
  }
  if (failures.length) {
    try {
      await rm(root, { recursive: true, force: true });
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    throw new AggregateError(failures, "Linux disk staging failed");
  }
}

if (import.meta.main) {
  const [sourceFile, outputDirectory] = process.argv.slice(2);
  if (!sourceFile || !outputDirectory) {
    console.error("usage: bun stage-disk-journal-transfer.ts <export.ndjson> <new-directory>");
    process.exitCode = 2;
  } else {
    await stageDiskJournalTransfer(sourceFile, outputDirectory);
  }
}
