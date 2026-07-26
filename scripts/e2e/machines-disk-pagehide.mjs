#!/usr/bin/env bun
// Smoke: mock VM dirties must land in disks/hda when the page hides (reload).
// Full XP is too heavy here — mock.saveDisk returns a fixed CBHD.
import { chromium } from "playwright";

const PORT = Number(process.env.PORT || 8765);
const BASE = `http://127.0.0.1:${PORT}/?user=diskpersist&mocknet=1`;

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage();
page.on("console", (msg) => {
  const t = msg.text();
  if (/\[machines\]|disk flush|error/i.test(t)) console.log("console:", t);
});

await page.goto(BASE, { waitUntil: "networkidle", timeout: 60_000 });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, {
  timeout: 30_000,
});
await page.evaluate(() => {
  localStorage["cb.boot.mobileWarningDismissed"] = "1";
});

const vmId = await page.evaluate(async () => {
  const store = await import("/js/apps/machines/store.ts");
  const vm = await store.createVm({
    name: "Persist Smoke",
    backendId: "mock",
    profileId: "mock-os",
  });
  await (await import("/js/app-registry.ts")).openApp("machines");
  return vm.id;
});
console.log("vm", vmId);

const manager = page.locator('.tk-window[app="machines"][name="Machines"]');
await manager.getByText("Persist Smoke").first().click({ timeout: 15_000 });
await manager.getByText("Start", { exact: true }).click({ timeout: 15_000 });
await page.locator('.tk-window[app="machines"] canvas').waitFor({ timeout: 15_000 });

const before = await page.evaluate(async (id) => {
  const store = await import("/js/apps/machines/store.ts");
  const disk = await store.loadDiskOverlay(id);
  const snap = await store.loadSnapshot(id);
  return { disk: disk?.size ?? 0, snap: snap?.size ?? 0 };
}, vmId);
console.log("before pagehide:", before);

await page.evaluate(() => {
  window.dispatchEvent(new Event("pagehide"));
});

let after = { disk: 0, snap: 0 };
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(250);
  after = await page.evaluate(async (id) => {
    const store = await import("/js/apps/machines/store.ts");
    const disk = await store.loadDiskOverlay(id);
    const snap = await store.loadSnapshot(id);
    return { disk: disk?.size ?? 0, snap: snap?.size ?? 0 };
  }, vmId);
  if (after.disk > 0 && after.snap > 0) break;
}
console.log("after pagehide:", after);

await browser.close();

if (!(after.disk > 0)) {
  console.error("FAIL: disk overlay empty after pagehide");
  process.exit(1);
}
if (!(after.snap > 0)) {
  console.error("FAIL: snapshot empty after pagehide");
  process.exit(1);
}
console.log("OK: pagehide flushed mock disk overlay + snapshot");
