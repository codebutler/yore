#!/usr/bin/env bun
// Round-trip: mock VM → pagehide flush → real reload → Start again must
// pass the persisted CBHD into boot() (proves load path, not just write).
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

async function waitForSw() {
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, {
    timeout: 30_000,
  });
  await page.evaluate(() => {
    localStorage["yore.boot.mobileWarningDismissed"] = "1";
  });
}

await page.goto(BASE, { waitUntil: "networkidle", timeout: 60_000 });
await waitForSw();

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

const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
await manager.getByText("Persist Smoke").first().click({ timeout: 15_000 });
await manager.getByText("Start", { exact: true }).click({ timeout: 15_000 });
await page.locator('.yore-window[app="machines"] canvas').waitFor({ timeout: 15_000 });

// Mock pulses HDD every ~350ms → debounced autosave at 5s. Wait for cache+VFS.
let flushed = { disk: 0, snap: 0 };
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(500);
  flushed = await page.evaluate(async (id) => {
    const store = await import("/js/apps/machines/store.ts");
    const disk = await store.loadDiskOverlay(id);
    return { disk: disk?.size ?? 0, snap: 0 };
  }, vmId);
  if (flushed.disk > 0) break;
}
console.log("after autosave (pre-reload):", flushed);
if (!(flushed.disk > 0)) {
  // Fall back: force pagehide flush (also exercises unload path).
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(250);
    flushed = await page.evaluate(async (id) => {
      const store = await import("/js/apps/machines/store.ts");
      const disk = await store.loadDiskOverlay(id);
      const snap = await store.loadSnapshot(id);
      return { disk: disk?.size ?? 0, snap: snap?.size ?? 0 };
    }, vmId);
    if (flushed.disk > 0) break;
  }
}
console.log("pre-reload VFS:", flushed);
if (!(flushed.disk > 0)) {
  console.error("FAIL: overlay never written before reload");
  await browser.close();
  process.exit(1);
}

// Real reload — IndexedDB must still hold the overlay.
await page.reload({ waitUntil: "networkidle", timeout: 60_000 });
await waitForSw();

const afterReload = await page.evaluate(async (id) => {
  const store = await import("/js/apps/machines/store.ts");
  const disk = await store.loadDiskOverlay(id);
  const snap = await store.loadSnapshot(id);
  const vms = await store.listVms();
  return {
    disk: disk?.size ?? 0,
    snap: snap?.size ?? 0,
    vmStillListed: vms.some((v) => v.id === id),
  };
}, vmId);
console.log("after reload (VFS):", afterReload);
if (!(afterReload.disk > 0) || !afterReload.vmStillListed) {
  console.error("FAIL: overlay/VM missing after reload — Start would boot pristine");
  await browser.close();
  process.exit(1);
}

// Start again — boot() must receive the overlay.
await page.evaluate(async () => {
  await (await import("/js/app-registry.ts")).openApp("machines");
});
const manager2 = page.locator('.yore-window[app="machines"][name="Machines"]');
await manager2.getByText("Persist Smoke").first().click({ timeout: 15_000 });
await page.evaluate(() => {
  (globalThis).__mockLastDiskOverlaySize = 0;
});
await manager2.getByText("Start", { exact: true }).click({ timeout: 15_000 });
await page.locator('.yore-window[app="machines"] canvas').waitFor({ timeout: 15_000 });

const bootOverlay = await page.evaluate(() => {
  return (globalThis).__mockLastDiskOverlaySize ?? 0;
});
console.log("boot() received overlay bytes:", bootOverlay);

await browser.close();

if (!(bootOverlay > 0)) {
  console.error("FAIL: Start after reload did not pass diskOverlay into boot()");
  process.exit(1);
}
console.log("OK: reload → Start loaded persisted overlay into boot()");
