// Headless recorder shutdown regression for Wine's final live-file flush.
// Run with record-desktop.ts --scenario scripts/native/wine-shutdown-smoke.ts.
import { readFile } from "node:fs/promises";
import type { RecorderDriver } from "./record-desktop.ts";

export default async function (driver: RecorderDriver): Promise<void> {
  const { writeBlob, stat } = await import("../../sdk/system/files.ts");
  const { loadAppModule } = await import("../../sdk/system/apps.ts");
  const path = "/Home/Documents/wine-shutdown-smoke.exe";
  const bytes = await readFile(new URL("../../vendor/wine-demos/putty/putty.exe", import.meta.url));
  await writeBlob(path, new Uint8Array(bytes));
  const entry = await stat(path);
  if (!entry) throw new Error("Wine test program was not written");
  const wine = await loadAppModule("berrrywine");
  if (!wine.openFile) throw new Error("Wine cannot open the test program");
  await wine.openFile(entry);
  await driver.wait(400);

  driver.record(false);
  // App retirement must await the worker's shutdown-done (or grace timeout)
  // before the desktop releases the VFS serving its live file requests.
  await driver.desktop.dispose();
  await driver.wait(200);
}
