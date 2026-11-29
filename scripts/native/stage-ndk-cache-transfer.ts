#!/usr/bin/env bun
/** Preserve every row of the browser NDK Dexie cache, including unpublished
 * events, in a new private SQLite staging root. This stage is not activated
 * until the profile compositor verifies and promotes all sections. */
import { Database } from "bun:sqlite";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseNdkCacheTransfer } from "../../sdk/system/nostr/internal/ndk-cache-transfer.ts";

export async function stageNdkCacheTransfer(
  sourceFile: string,
  outputDirectory: string,
): Promise<void> {
  const source = Bun.file(resolve(sourceFile));
  if (!(await source.exists())) throw new Error("NDK cache transfer file does not exist");
  const root = resolve(outputDirectory);
  // Never reuse or clean up a caller's existing directory on a bad transfer.
  await mkdir(root, { mode: 0o700 });
  let failure: unknown;
  let database: Database | null = null;
  let inTransaction = false;
  try {
    database = new Database(join(root, "yore-ndk-cache.sqlite3"), { create: true });
    database.run(`CREATE TABLE cache_record (
      store TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      PRIMARY KEY(store, key))`);
    const put = database.query("INSERT INTO cache_record(store, key, value) VALUES (?, ?, ?)");
    const read = database.query<{ value: string }, [string, string]>(
      "SELECT value FROM cache_record WHERE store=? AND key=?",
    );
    database.run("BEGIN IMMEDIATE");
    inTransaction = true;
    const parser = parseNdkCacheTransfer(source.stream());
    let receipt: Awaited<ReturnType<typeof parser.next>>["value"];
    for (;;) {
      const next = await parser.next();
      if (next.done) {
        receipt = next.value;
        break;
      }
      const key = JSON.stringify(next.value.key);
      const value = JSON.stringify(next.value.value);
      put.run(next.value.store, key, value);
      if (read.get(next.value.store, key)?.value !== value)
        throw new Error("Staged NDK cache row differs from its transfer");
    }
    database.run("COMMIT");
    inTransaction = false;
    database.close();
    database = null;
    await chmod(join(root, "yore-ndk-cache.sqlite3"), 0o600);
    await writeFile(
      join(root, "ndk-cache-import-receipt.json"),
      JSON.stringify({ schema: 1, section: "ndk-cache", ...receipt }) + "\n",
    );
  } catch (error) {
    failure = error;
  } finally {
    if (database) {
      if (inTransaction)
        try {
          database.run("ROLLBACK");
        } catch (error) {
          failure = new AggregateError([failure, error], "NDK cache import and rollback failed");
        }
      try {
        database.close();
      } catch (error) {
        failure = new AggregateError([failure, error], "NDK cache import and close failed");
      }
    }
  }
  if (failure !== undefined) {
    try {
      await rm(root, { recursive: true, force: true });
    } catch (error) {
      throw new AggregateError([failure, error], "NDK cache import and cleanup failed");
    }
    // oxlint-disable-next-line typescript/only-throw-error -- rethrow the exact captured import failure after removing the partial stage
    throw failure;
  }
}

if (import.meta.main) {
  const [sourceFile, outputDirectory] = process.argv.slice(2);
  if (!sourceFile || !outputDirectory || process.argv.length !== 4)
    throw new Error("Usage: bun stage-ndk-cache-transfer.ts <export.ndjson> <new-directory>");
  await stageNdkCacheTransfer(sourceFile, outputDirectory);
}
