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
}) });
module("shell/desktop/index.ts", { initDesktop: async () => {
  if (failDesktop) throw new Error("desktop startup failed");
  return install("desktop")();
} });
module("shell/desktop/context-menu.ts", { initDesktopContextMenu: install("context") });
module("shell/window-shortcuts.ts", { initWindowShortcuts: install("shortcuts") });
module("sdk/system/desktops.ts", { initVirtualDesktops: install("workspaces") });
module("shell/run-dialog.ts", { initRunDialog: install("run") });
module("sdk/system/dialog/internal/file-picker-browse.ts", { providePickerBrowseView: install("picker") });
module("shell/startup.ts", { runStartupItems: async () => {} });
module("sdk/system/apps.ts", { startAppProviders: async () => {} });
module("sdk/system/screensaver/internal/policy.ts", { initScreensaver: install("saver") });
module("shell/screensaver-runner.ts", {
  runSaver: () => {},
  isSaverActive: () => false,
  disposeScreensaverRunner: () => {},
});
module("sdk/system/keyboard.ts", { pushHandler: () => () => {} });
module("sdk/gui/internal/painter-workers.ts", { providePainterWorkers: () => {} });
module("sdk/platform/drawing/painter-worker-host.ts", { spawnPainterWorker: () => {} });
module("sdk/gui/internal/engine-services.ts", {
  provideEngineBusyNotice: () => {}, provideGeckoServices: () => {},
});
module("sdk/lib/gecko/controller.ts", { createGeckoController: () => {} });
module("sdk/system/clipboard/internal/clipboard.ts", { initClipboard: install("clipboard") });
module("sdk/system/scripting/internal/system-events.ts", {
  installScriptingBridges: () => {}, _uninstallScriptingBridges: install("scripting")(),
});
module("shell/tray/yorenet.ts", { initNetwork: install("yorenet") });
module("shell/system-defaults.ts", { seedSystemDefaults: async () => {} });
module("shell/awareness.ts", { installAwareness: install("awareness") });
module("sdk/platform/storage.ts", { readLocalStorage: () => null });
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
module("sdk/platform/renderer/dom/compositor.ts", { installDesktopHost: () => {} });
module("shell/boot-session.ts", { reportBootPhase: () => {} });
module("shell/cyber-fx/index.ts", { installCyberFx: () => () => {} });
module("sdk/platform/renderer/dom/desktop-bootstrap.ts", {
  prepareGridHighlightTitles: () => {}, notifyDesktopHostLayoutChanged: () => {},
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
const boot = await startDesktop({ environment: { services: { assets: {} } } });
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
const failedBoot = startDesktop({ environment: { services: { assets: {} } } }).catch(error => {
  rolledBack = true; return error;
});
while (!calls.includes("disable")) await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(rolledBack, false);
finishShutdown();
const failure = await failedBoot;
assert.equal(failure.errors[0].message, "desktop startup failed");
assert.equal(failure.errors[1].errors[0].message, "taskbar cleanup failed");
assert.ok(calls.includes("meta"));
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
