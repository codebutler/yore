// Headless recorder teardown with Buzz and two live guest workers.
// Run record-desktop.ts with --paused; the scenario records six seconds after
// mIRC and Wallops open, then returns for normal recorder-owned disposal.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { RecorderDriver } from "./record-desktop.ts";

// The recorder imports scenarios before booting the desktop. Use the local
// network fixture so Buzz sign-on does not depend on an external relay.
Object.defineProperty(globalThis, "location", {
  configurable: true,
  value: { search: "?mocknet=1" },
});

export default async function (driver: RecorderDriver): Promise<void> {
  const apps = await import("../../sdk/system/apps.ts");
  const files = await import("../../sdk/system/files.ts");
  const { buzzServiceRefCount } = await import("../../sdk/system/chat-proxy.ts");
  const titles = (app: string) => apps.appWindows(app).map((window) => window.getTitle());

  await driver.desktop.owner.runtime.openApp("buzz");
  await driver.until("Buzz sign-on", () => buzzServiceRefCount() === 1, 30_000);

  // Keep the packaged mIRC companions beside the executable. A bare PE exits
  // before it reaches the live guest worker exercised by this smoke test.
  const dir = "/Home/Documents/mIRC";
  await files.mkdir(dir).catch(() => {});
  for (const name of ["mirc.exe", "mirc.ini", "servers.ini", "urls.ini", "mirc.chm"]) {
    const bytes = await readFile(new URL(`../../vendor/wine-demos/mirc/${name}`, import.meta.url));
    await files.writeBlob(`${dir}/${name}`, new Uint8Array(bytes));
  }
  const mirc = await files.stat(`${dir}/mirc.exe`);
  if (!mirc) throw new Error("mIRC was not staged");
  const wine = await apps.loadAppModule("berrrywine");
  if (!wine.openFile) throw new Error("Wine has no file launcher");
  await wine.openFile(mirc);
  await driver.until(
    "mIRC guest window",
    () => titles("berrrywine").some((title) => /mIRC/i.test(title)),
    120_000,
  );

  const executor = await apps.loadAppModule("executor");
  await executor.show?.();
  await driver.until("Executor hub", () => titles("executor").includes("Executor"), 30_000);
  const wallops = await files.stat("/Home/Library/executor/Mac/Wallops");
  if (!wallops) throw new Error("Bundled Wallops was not seeded");
  if (!executor.openFile) throw new Error("Executor has no file launcher");
  await executor.openFile(wallops);
  await driver.until(
    "Wallops guest window",
    () => titles("executor").some((title) => /Wallops/i.test(title)),
    120_000,
  );
  await driver.wait(1000);

  console.log("[busy-shutdown-smoke] windows", {
    buzz: titles("buzz"),
    wine: titles("berrrywine"),
    executor: titles("executor"),
  });
  const screenshot =
    process.env.YORE_BUSY_SHUTDOWN_SHOT ?? join(tmpdir(), "yore-busy-shutdown-smoke.png");
  await driver.screenshot(screenshot);
  console.log(`[busy-shutdown-smoke] screenshot: ${screenshot}`);
  driver.record(true);
  await driver.wait(6000);
  driver.record(false);
  console.log("[busy-shutdown-smoke] returning for normal recorder shutdown");
}
