import { expect, test } from "bun:test";

test("shared boot awaits pending restore and all cleanup on shutdown and startup rollback", async () => {
  const root = new URL("../", import.meta.url).pathname;
  const child = Bun.spawn(
    [
      process.execPath,
      "--eval",
      `
import { mock } from "bun:test";
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const calls = [];
const module = (path, exports) => mock.module(root + path, () => exports);
const install = name => () => () => { calls.push(name); };
let failDesktop = false;
module("sdk/system/appearance/internal/cursor.ts", { installCursorTracker: install("cursor") });
module("shell/meta-tracker.ts", { installMetaTracker: install("meta") });
module("sdk/system/windows/internal/index.ts", { init: install("windows") });
module("shell/taskbar/index.ts", { createDesktopShell: () => ({
  dispose: () => { calls.push("taskbar"); throw new Error("taskbar cleanup failed"); },
  finishBootstrap: () => {},
  quickLaunch: { ready: async () => { calls.push("pins-ready"); } },
}) });
module("shell/desktop/index.ts", { initDesktop: async () => {
  if (failDesktop) throw new Error("desktop startup failed");
  calls.push("desktop-ready");
  return install("desktop")();
} });
module("shell/desktop/context-menu.ts", { initDesktopContextMenu: install("context") });
module("shell/window-shortcuts.ts", { initWindowShortcuts: install("shortcuts") });
module("shell/window-switcher.ts", { initWindowSwitcher: install("switcher") });
module("sdk/system/desktops.ts", { initVirtualDesktops: install("workspaces") });
module("shell/run-dialog.ts", { initRunDialog: install("run") });
module("sdk/system/dialog/internal/file-picker-browse.ts", { providePickerBrowseView: install("picker") });
module("shell/startup.ts", { runStartupItems: async () => {
  assert.ok(calls.includes("desktop-ready"));
  assert.ok(calls.includes("pins-ready"));
  calls.push("startup");
} });
// A started provider session always yields its async cleanup, even with no providers.
module("sdk/system/apps.ts", { startAppProviders: async () => () => Promise.resolve() });
module("sdk/system/screensaver/internal/policy.ts", { initScreensaver: install("saver") });
module("shell/screensaver-runner.ts", {
  runSaver: () => {},
  isSaverActive: () => false,
  disposeScreensaverRunner: () => {},
});
module("sdk/system/keyboard.ts", { pushHandler: () => () => {} });
module("sdk/gui/internal/painter-workers.ts", {
  providePainterWorkers: () => {},
  onPainterWorkersWithdrawn: () => () => {},
  canSpawnPainterWorkers: () => false,
  spawnPainterWorker: () => {},
});
module("sdk/platform/drawing/painter-worker-host.ts", { spawnPainterWorker: () => {} });
module("sdk/system/clipboard/internal/clipboard.ts", { initClipboard: install("clipboard") });
module("sdk/system/scripting/internal/system-events.ts", {
  installScriptingBridges: () => {}, _uninstallScriptingBridges: install("scripting")(),
});
module("shell/tray/yorenet.ts", { initNetwork: install("yorenet") });
module("shell/internet-toast.ts", { initInternetToast: install("internet-toast") });
module("shell/appletalk-trigger.ts", { initAppleTalkTrigger: install("appletalk-trigger") });
module("shell/smb-trigger.ts", { initSmbTrigger: install("smb-trigger") });
module("shell/system-defaults.ts", { seedSystemDefaults: async () => {} });
module("shell/awareness.ts", { installAwareness: install("awareness") });
module("sdk/system/contacts/internal/follow.ts", { followPresence: install("contacts-follow") });
let networkEnabled = true;
module("sdk/platform/storage.ts", {
  readLocalStorage: () => networkEnabled ? null : "0",
  writeLocalStorage: () => true,
});
module("sdk/platform/files.ts", { canPickHostDirectory: () => true });
let finishRemount;
let remount = new Promise(resolve => { finishRemount = resolve; });
let filesystemBound = true;
module("sdk/system/files/internal/host-mount.ts", {
  remountRemembered: async () => {
    calls.push("remount-started");
    await remount;
    assert.equal(filesystemBound, true);
    calls.push("remount-finished");
  },
});
let finishRestore;
let finishShutdown;
let restore = new Promise(resolve => { finishRestore = resolve; });
let shutdown = new Promise(resolve => { finishShutdown = resolve; });
module("sdk/system/vnet.ts", {
  restore: () => { calls.push("restore"); return restore; },
  disable: options => {
    assert.deepEqual(options, { persist: false });
    calls.push("disable"); return shutdown;
  },
});
const { startDesktop } = await import(root + "shell/boot.ts");
const { DESKTOP_BOOT_SERVICES } = await import(root + "shell/boot-services-full.ts");
const boot = await startDesktop({ bootServices: DESKTOP_BOOT_SERVICES, environment: { services: { assets: {} } }, platform: { desktop: { shellMounted() {}, desktopLaidOut() {} } } });
while (!calls.includes("restore") || !calls.includes("remount-started")) await new Promise(resolve => setTimeout(resolve, 0));
const disposal = boot.dispose();
assert.equal(calls.at(-1), "disable");
assert.equal(boot.dispose(), disposal);
let settled = false;
const result = disposal.catch(error => { settled = true; return error; });
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(settled, false);
assert.ok(calls.includes("meta"));
finishShutdown();
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(settled, false);
finishRestore();
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(settled, false);
finishRemount();
const error = await result;
filesystemBound = false;
assert.ok(calls.includes("remount-finished"));
assert.deepEqual(error.errors.map(e => e.message), ["taskbar cleanup failed"]);
assert.equal(calls.filter(c => c === "disable").length, 1);

calls.length = 0;
filesystemBound = true;
remount = Promise.resolve();
failDesktop = true;
restore = Promise.resolve();
shutdown = new Promise(resolve => { finishShutdown = resolve; });
let rolledBack = false;
const failedBoot = startDesktop({ bootServices: DESKTOP_BOOT_SERVICES, environment: { services: { assets: {} } }, platform: { desktop: { shellMounted() {}, desktopLaidOut() {} } } }).catch(error => {
  rolledBack = true; return error;
});
while (!calls.includes("disable")) await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(rolledBack, false);
finishShutdown();
const failure = await failedBoot;
assert.equal(failure.errors[0].message, "desktop startup failed");
assert.equal(failure.errors[1].errors[0].message, "taskbar cleanup failed");
assert.ok(calls.includes("meta"));
assert.ok(!calls.includes("startup"));
calls.length = 0;
failDesktop = false;
const localBoot = await startDesktop({ bootServices: [], environment: { services: { assets: {} } }, platform: { desktop: { shellMounted() {}, desktopLaidOut() {} } } });
const localFailure = await localBoot.dispose().catch(error => error);
assert.deepEqual(localFailure.errors.map(e => e.message), ["taskbar cleanup failed"]);
assert.ok(calls.includes("desktop-ready") && calls.includes("startup"));
for (const service of ["restore", "disable", "yorenet", "internet-toast", "appletalk-trigger", "smb-trigger", "awareness"]) assert.ok(!calls.includes(service), service);
calls.length = 0;
let finishService;
let reenteredDisposal;
const servicePending = new Promise(resolve => { finishService = resolve; });
const multiBoot = await startDesktop({
  bootServices: [
    () => ({ beginShutdown() { calls.push("service-failed"); throw new Error("service shutdown failed"); } }),
    () => ({
      afterShellMounted(own) { own(() => calls.push("service-cleanup")); },
      beginShutdown() { calls.push("service-pending"); reenteredDisposal = multiBoot.dispose(); return servicePending; },
    }),
  ],
  environment: { services: { assets: {} } },
  platform: { desktop: { shellMounted() {}, desktopLaidOut() {} } },
});
let multiSettled = false;
const originalDisposal = multiBoot.dispose();
assert.equal(reenteredDisposal, originalDisposal);
const multiDisposal = originalDisposal.catch(error => { multiSettled = true; return error; });
assert.deepEqual(calls.slice(-2), ["service-failed", "service-pending"]);
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(multiSettled, false);
assert.ok(calls.includes("service-cleanup") && calls.includes("meta"));
finishService();
const multiFailure = await multiDisposal;
assert.deepEqual(multiFailure.errors.map(e => e.message), ["service shutdown failed", "taskbar cleanup failed"]);
calls.length = 0;
networkEnabled = false;
const disabledBoot = await startDesktop({ bootServices: DESKTOP_BOOT_SERVICES, environment: { services: { assets: {} } }, platform: { desktop: { shellMounted() {}, desktopLaidOut() {} } } });
assert.ok(!calls.includes("restore"));
const disabledFailure = await disabledBoot.dispose().catch(error => error);
assert.deepEqual(disabledFailure.errors.map(e => e.message), ["taskbar cleanup failed"]);
// TCP/IP can be enabled in Settings after boot; shutdown still reaches the
// module even though this lifetime never restored it.
assert.equal(calls.filter(c => c === "disable").length, 1);
console.log("shared boot disposal assertions passed");
`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  expect(stdout).toContain("shared boot disposal assertions passed");
});
