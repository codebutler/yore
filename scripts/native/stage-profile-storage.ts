#!/usr/bin/env bun
// Stage only the preferences and service-database section of a browser
// profile. This is intentionally not an activation command: files, history,
// media caches and engine journals must join the bundle first (#1264).
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  exportProfileStorage,
  importProfileStorage,
  validateProfileStorage,
} from "../../sdk/platform/profile-transfer.ts";
import { createNativeServiceStorage, createNativeStorage } from "./desktop.ts";

/** The output directory must not exist. On failure, only this newly created
 * directory is removed; no existing profile or export is touched. */
export async function stageProfileStorage(source: unknown, outputDirectory: string): Promise<void> {
  const decoded = await validateProfileStorage(source);
  const root = resolve(outputDirectory);
  // Preferences and service rows may contain personal data. An ordinary
  // directory umask can leave the staged SQLite files readable by others.
  await mkdir(root, { mode: 0o700 });
  let settings: ReturnType<typeof createNativeStorage> | null = null;
  let services: ReturnType<typeof createNativeServiceStorage> | null = null;
  const failures: unknown[] = [];
  try {
    settings = createNativeStorage(root);
    services = createNativeServiceStorage(root);
    await importProfileStorage(source, settings, services);
    const reread = await exportProfileStorage(settings, services);
    if (reread.sha256 !== (source as { sha256: string }).sha256)
      throw new Error("Staged profile storage differs from its export");
    await writeFile(
      `${root}/storage-import-receipt.json`,
      JSON.stringify({
        schema: 1,
        section: "preferences-and-services",
        sha256: reread.sha256,
        settings: decoded.settings.length,
        rows: decoded.databases.reduce(
          (total, db) => total + db.stores.reduce((count, store) => count + store.rows.length, 0),
          0,
        ),
      }) + "\n",
    );
  } catch (error) {
    failures.push(error);
  }
  try {
    await services?.dispose();
  } catch (error) {
    failures.push(error);
  }
  try {
    settings?.dispose();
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
    throw new AggregateError(failures, "Profile storage staging failed");
  }
}

if (import.meta.main) {
  const source = process.argv[2];
  const output = process.argv[3];
  if (!source || !output)
    throw new Error(
      "Usage: bun scripts/native/stage-profile-storage.ts <export.json> <new-directory>",
    );
  await stageProfileStorage(JSON.parse(await readFile(source, "utf8")), output);
  console.log(`Staged preferences and service databases in ${resolve(output)}`);
}
