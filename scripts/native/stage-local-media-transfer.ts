#!/usr/bin/env bun
// Stage the browser's local upload cache without activating a native profile.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseLocalMediaTransfer } from "../../sdk/system/nostr/internal/local-media-transfer.ts";
import type { LocalMediaReceiptEntry } from "./local-media.ts";

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}

export async function stageLocalMediaTransfer(
  sourceFile: string,
  outputDirectory: string,
): Promise<void> {
  const source = Bun.file(resolve(sourceFile));
  if (!(await source.exists())) throw new Error("Local media transfer file does not exist");
  const root = resolve(outputDirectory);
  await mkdir(root, { mode: 0o700 });
  const failures: unknown[] = [];
  try {
    const mediaDir = join(root, "local-media");
    await mkdir(mediaDir, { mode: 0o700 });
    const parser = parseLocalMediaTransfer(source.stream());
    const entries: LocalMediaReceiptEntry[] = [];
    const seen = new Set<string>();
    let receipt: { count: number; sha256: string; origin: string };
    while (true) {
      const next = await parser.next();
      if (next.done) {
        receipt = next.value;
        break;
      }
      const { url, mime, sha256, blob } = next.value;
      if (entries.length >= 100_000) throw new TypeError("Too many local media entries");
      const path = join(mediaDir, sha256);
      if (!seen.has(sha256)) {
        await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
        seen.add(sha256);
      }
      const staged = new Uint8Array(await readFile(path));
      if (!equalBytes(staged, new Uint8Array(await blob.arrayBuffer())))
        throw new Error("Staged local media differs from its transfer");
      entries.push({ url, mime, sha256, size: blob.size });
    }
    const manifest = JSON.stringify({ schema: 1, section: "local-media", ...receipt, entries });
    if (Buffer.byteLength(manifest) + 1 > 32 * 1024 * 1024)
      throw new TypeError("Local media receipt is too large");
    await writeFile(join(root, "local-media-import-receipt.json"), manifest + "\n");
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
    throw new AggregateError(failures, "Local media staging failed");
  }
}

if (import.meta.main) {
  const [sourceFile, outputDirectory] = process.argv.slice(2);
  if (!sourceFile || !outputDirectory) {
    console.error("usage: bun stage-local-media-transfer.ts <export.ndjson> <new-directory>");
    process.exitCode = 2;
  } else {
    await stageLocalMediaTransfer(sourceFile, outputDirectory);
  }
}
