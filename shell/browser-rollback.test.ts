import { expect, test } from "bun:test";

const root = new URL("../", import.meta.url).pathname;

async function runIsolated(source: string) {
  const child = Bun.spawn([process.execPath, "--eval", source], { stdout: "pipe", stderr: "pipe" });
  const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
}

for (const stage of ["host", "styles", "runtime", "input", "cleanup"]) {
  test(`browser acquisition rolls back ${stage} failure without losing the original error`, async () => {
    await runIsolated(`
import { mock } from "bun:test";
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const stage = ${JSON.stringify(stage)};
const calls = [];
const original = new Error(stage + " failed");
const module = (path, exports) => mock.module(root + path, () => exports);
module("shell/bootstrap-host.ts", { releaseBrowserHost: () => { calls.push("mechanisms"); } });
module("shell/bootstrap-preferences.ts", { releaseBrowserPreferences: () => { calls.push("preferences"); } });
module("shell/bootstrap-input.ts", { releaseBrowserInput: () => {}, browserInputContext: {} });
module("sdk/platform/renderer/dom-bootstrap.ts", { bootstrapDomUi: () => {
  if (stage === "host") throw original;
  return {
    input: { source: { target: () => ({ windowId: null, background: true }), cancelSession() {} }, attach: () => { if (stage === "input") throw original; return () => {}; } },
    keyboard: { ingress: { captureCancellation: () => ({ finish() {} }) }, routeDesktop: () => () => { calls.push("keys"); } },
    environment: {}, loadCanvasKit: () => {}, scrollY: () => 0, windowRoot: () => ({}), revealWindows: () => {}, dispose: () => {
    calls.push("host");
    if (stage === "cleanup") throw new Error("host cleanup failed");
  } };
} });
module("sdk/platform/renderer/dom/dom-styles.ts", { installDomStyles: () => {
  if (stage === "styles") throw original;
} });
module("shell/browser-window-composition.ts", { browserWindowComposition: {} });
module("sdk/system/files/internal/browser-files.ts", { vfs: {} });
module("sdk/platform/lifecycle.ts", {
  isPageHidden: () => false,
  onPageHide: () => () => {},
  onVisibilityChange: () => () => {},
  isOnScreen: () => true,
  onScreenChange: () => () => {},
});
module("sdk/system/environment/internal/boot-flags.ts", { desktopRendererChoice: () => "dom" });
module("shell/desktop-runtime.ts", { createDesktopRuntime: async () => {
  if (stage === "input") return { windows: {}, dispose: () => { calls.push("owner"); } };
  throw original;
} });
module("shell/browser-host-platform.ts", { browserHostPlatform: {} });
module("shell/bootstrap-identity.ts", { disposeIdentityPersistence: async () => {
  calls.push("identity");
  if (stage === "cleanup") throw new Error("identity cleanup failed");
} });
module("shell/bootstrap-storage.ts", {
  releaseBrowserStoragePersistence: () => { calls.push("persistence"); },
  releaseBrowserServiceStorage: () => { calls.push("service"); },
  releaseBrowserStorage: () => {
    calls.push("storage");
    if (stage === "cleanup") throw new Error("storage cleanup failed");
  }
});
module("shell/bootstrap-files.ts", { releaseBrowserFiles: () => {
  calls.push("files");
  if (stage === "cleanup") throw new Error("files cleanup failed");
} });
const error = await import(root + "shell/bootstrap-ui.ts").catch(error => error);
assert.deepEqual(calls, [
  ...(stage === "input" ? ["keys", "owner"] : []),
  "mechanisms", "preferences", "identity", "files", "service", "persistence", "storage", ...(stage === "host" ? [] : ["host"])
]);
if (stage === "cleanup") {
  assert.equal(error.errors[0], original);
  assert.deepEqual(error.errors.slice(1).map(e => e.message), ["identity cleanup failed", "files cleanup failed", "storage cleanup failed", "host cleanup failed"]);
} else assert.equal(error, original);
`);
  });
}

for (const mode of ["normal", "cleanup-error", "acquisition-error"]) {
  test(`browser terminal ${mode} waits for apps and identity before retiring remaining hosts`, async () => {
    await runIsolated(`
import { mock } from "bun:test";
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const mode = ${JSON.stringify(mode)};
const calls = [];
const failures = [new Error("apps"), new Error("identity"), new Error("storage"), new Error("files"), new Error("host")];
const module = (path, exports) => mock.module(root + path, () => exports);
module("shell/bootstrap-input.ts", { releaseBrowserInput: () => {}, browserInputContext: {} });
let finishApps, finishIdentity;
const apps = new Promise(resolve => { finishApps = resolve; });
const identity = new Promise(resolve => { finishIdentity = resolve; });
module("shell/bootstrap-host.ts", { releaseBrowserHost: () => { calls.push("mechanisms"); } });
module("shell/bootstrap-preferences.ts", { releaseBrowserPreferences: () => { calls.push("preferences"); } });
module("sdk/platform/renderer/dom-bootstrap.ts", { bootstrapDomUi: () => ({
  environment: {}, loadCanvasKit: () => {}, scrollY: () => 0, windowRoot: () => ({}), revealWindows: () => {},
  input: { source: { target: () => ({ windowId: null, background: true }), cancelSession() {} }, attach: () => () => {} },
  keyboard: { ingress: { captureCancellation: () => ({ finish() {} }) }, routeDesktop: () => () => {} },
  dispose: () => { calls.push("host"); if (mode === "cleanup-error") throw failures[4]; }
}) });
module("sdk/platform/renderer/dom/dom-styles.ts", { installDomStyles: () => {} });
module("shell/browser-window-composition.ts", { browserWindowComposition: {} });
module("sdk/system/files/internal/browser-files.ts", { vfs: {} });
module("sdk/platform/lifecycle.ts", {
  isPageHidden: () => false,
  onPageHide: () => () => {},
  onVisibilityChange: () => () => {},
  isOnScreen: () => true,
  onScreenChange: () => () => {},
});
module("sdk/system/environment/internal/boot-flags.ts", { desktopRendererChoice: () => "dom" });
module("shell/browser-host-platform.ts", { browserHostPlatform: {} });
module("shell/design-notes/index.ts", { initDesignNotes: () => () => {} });
let started = false;
module("shell/desktop-runtime.ts", { createDesktopRuntime: async () => {
  if (mode === "acquisition-error") throw failures[0];
  return { runtime: {}, windows: {}, dispose: async () => {
    // A start that failed is rolling back: hold nothing, so its error is seen.
    if (!started) { finishApps(); finishIdentity(); }
    calls.push("apps"); await apps; calls.push("apps-done");
    if (mode === "cleanup-error") throw failures[0];
  } };
} });
module("shell/bootstrap-identity.ts", { disposeIdentityPersistence: async () => {
  calls.push("identity"); await identity; calls.push("identity-done");
  if (mode === "cleanup-error") throw failures[1];
} });
module("shell/bootstrap-storage.ts", {
  releaseBrowserStoragePersistence: () => { calls.push("persistence"); },
  releaseBrowserServiceStorage: () => { calls.push("service"); },
  releaseBrowserStorage: () => {
    calls.push("storage"); if (mode === "cleanup-error") throw failures[2];
  }
});
module("shell/bootstrap-files.ts", { releaseBrowserFiles: () => {
  calls.push("files"); if (mode === "cleanup-error") throw failures[3];
} });
let disposal;
if (mode === "acquisition-error") disposal = import(root + "shell/bootstrap-ui.ts");
else {
  const { desktopUi } = await import(root + "shell/bootstrap-ui.ts");
  started = true;
  disposal = desktopUi.dispose();
  assert.equal(desktopUi.dispose(), disposal);
}
let settled = false;
const result = disposal.then(() => { settled = true; }, error => { settled = true; return error; });
if (mode !== "acquisition-error") {
  while (!calls.includes("apps")) await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(calls, ["apps"]);
  assert.equal(settled, false);
  finishApps();
}
while (!calls.includes("identity")) await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(settled, false);
assert.equal(calls.includes("service"), false);
assert.equal(calls.includes("persistence"), false);
assert.equal(calls.includes("storage"), false);
finishIdentity();
const error = await result;
assert.deepEqual(calls, [
  ...(mode === "acquisition-error" ? [] : ["apps", "apps-done"]),
  "mechanisms", "preferences", "identity", "identity-done", "files", "service", "persistence", "storage", "host"
]);
if (mode === "normal") assert.equal(error, undefined);
else if (mode === "acquisition-error") assert.equal(error, failures[0]);
else assert.deepEqual(error.errors, [failures[0],failures[1],failures[3],failures[2],failures[4]]);
`);
  });
}

for (const stage of ["vfs", "session", "desktop", "reveal", "cleanup"]) {
  test(`browser startup awaits owner rollback after ${stage} failure`, async () => {
    await runIsolated(`
import { mock } from "bun:test";
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const stage = ${JSON.stringify(stage)};
const original = new Error(stage + " failed");
const calls = [];
const module = (path, exports) => mock.module(root + path, () => exports);
module("shell/bootstrap-input.ts", { releaseBrowserInput: () => {}, browserInputContext: {} });
module("shell/bootstrap-host.ts", {
  installBrowserDesktopSheets: () => {},
  revealBrowserDesktopWhenFontsReady: onReady => onReady(),
});
for (const path of ["shell/bootstrap-preferences.ts", "shell/bootstrap-storage.ts", "shell/bootstrap-files.ts", "shell/bootstrap-identity.ts",
  "shell/bootstrap-pdf.ts", "sdk/system/environment/internal/mobile.ts", "shell/long-press.ts", "shell/bootstrap-meta.ts",
  "sdk/system/appearance/internal/accent-prefs.ts", "sdk/system/keyboard.ts", "sdk/system/appearance/internal/anim-speed.ts"])
  module(path, {});
module("shell/bootstrap-files.ts", { browserHomeSeedScope: "legacy" });
let finishDispose;
const pending = new Promise(resolve => { finishDispose = resolve; });
let stopShell;
module("shell/bootstrap-ui.ts", { desktopUi: {
  environment: {}, apps: {}, windows: {}, vfs: {}, platform: { launchLink: () => null }, revealWindows: () => {},
  ownShell: stop => { calls.push("own-shell"); stopShell = stop; },
  dispose: async () => {
    calls.push("dispose-start"); await pending; await stopShell?.(); calls.push("dispose-end");
    if (stage === "cleanup") throw new Error("cleanup failed");
  },
} });
module("shell/boot.ts", { startDesktop: async () => {
  calls.push("desktop");
  if (stage === "desktop" || stage === "cleanup") throw original;
  return { dispose: async () => { calls.push("shell-dispose"); } };
} });
module("shell/ui-sounds/index.ts", { armUiSounds: () => () => {} });
module("sdk/system/urls.ts", { dispatchUrl: async () => {} });
module("shell/boot-session.ts", {
  mountBootCurtain: () => {},
  reportBootProgress: () => {},
  runBootSession: async () => { calls.push("session"); if (stage === "session") throw original; },
  revealDesktop: async () => { calls.push("reveal"); if (stage === "reveal") throw original; },
});
module("sdk/system/files/internal/boot.ts", { init: async () => {
  calls.push("vfs"); if (stage === "vfs") throw original;
} });
let settled = false;
const loading = import(root + "shell/browser-desktop.ts").then(m => m.boot()).catch(error => { settled = true; return error; });
while (!calls.includes("dispose-start") && !settled) await new Promise(resolve => setTimeout(resolve, 0));
assert.ok(calls.includes("dispose-start"));
assert.equal(settled, false);
finishDispose();
const error = await loading;
assert.equal(calls.at(-1), "dispose-end");
if (stage === "cleanup") {
  assert.equal(error.errors[0], original);
  assert.equal(error.errors[1].message, "cleanup failed");
} else assert.equal(error, original);
if (stage === "vfs") assert.equal(calls.includes("session"), false);
if (stage === "session") assert.equal(calls.includes("desktop"), false);
if (stage === "reveal") assert.equal(calls.includes("shell-dispose"), true);
`);
  });
}

test("simultaneous profile boots admit one desktop and handoff waits for its flush", async () => {
  await runIsolated(`
import { mock } from "bun:test";
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const { createMemoryLockManager, acquireResourceLock } = await import(root + "sdk/system/locks.ts");
Object.defineProperty(navigator, "locks", {value: createMemoryLockManager()});
const notices = [];
mock.module(root + "sdk/platform/renderer/dom/profile-notice.ts", () => ({
  showProfileNotice() {
    const notice = {onRequest(fn) { this.click = fn; }, title() {}, wait() {}, retry() {}, close() {}};
    notices.push(notice);
    return notice;
  }
}));
mock.module(root + "sdk/platform/browser-storage.ts", () => ({
  browserStorage: {session: {get: () => null}}
}));
const { enterBrowserProfile } = await import(root + "shell/browser-profile.ts");
const first = enterBrowserProfile();
const second = enterBrowserProfile();
let granted = false;
void second.then(() => { granted = true; });
const owner = await first;
const flushing = Promise.withResolvers();
const stopped = Promise.withResolvers();
owner(async () => { stopped.resolve(); await flushing.promise; });
assert.equal(notices.length, 1);
notices[0].click();
await stopped.promise;
assert.equal(granted, false);
assert.equal(await acquireResourceLock("yore.profile"), null);
flushing.resolve();
await second;
assert.equal(granted, true);
assert.equal(await acquireResourceLock("yore.profile"), null);
process.exit(0);
`);
});

test("a waiter keeps the profile fenced until its recovery navigation replaces it", async () => {
  await runIsolated(`
import { mock } from "bun:test";
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const { createMemoryLockManager, acquireResourceLock } = await import(root + "sdk/system/locks.ts");
Object.defineProperty(navigator, "locks", {value: createMemoryLockManager()});
const oldOwner = await acquireResourceLock("yore.profile");
let click;
let probes = 0;
mock.module(root + "sdk/platform/browser-page-host.ts", () => ({
  browserPageHost: {},
  showProfileNotice: () => ({ onRequest(fn) { click = fn; }, wait() {}, close() {} }),
  checkProfileWorker: async () => { probes++; return "reloading"; },
  onProfilePageCache: () => () => {},
}));
mock.module(root + "sdk/platform/browser-storage.ts", () => ({
  browserStorage: {session: {get: () => null}}
}));
const { enterBrowserProfile } = await import(root + "shell/browser-profile.ts");
let booted = false;
void enterBrowserProfile().then(() => { booted = true; });
await new Promise(resolve => setTimeout(resolve, 0));
await oldOwner.release();
click();
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(probes, 1);
assert.equal(booted, false);
assert.equal(await acquireResourceLock("yore.profile"), null);
process.exit(0);
`);
});

test("a timed-out profile probe preserves a successor in the same registration", async () => {
  await runIsolated(`
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const { checkProfileWorker } = await import(root + "sdk/platform/browser-page-host.ts");
const controller = { scriptURL: new URL("file://" + root + "sw.js").href };
let unregisters = 0;
let reloads = 0;
const registration = { active: controller, unregister() { unregisters++; } };
Object.defineProperty(navigator, "serviceWorker", { value: {
  controller, getRegistration: async () => registration,
} });
globalThis.location = { reload() { reloads++; } };
AbortSignal.timeout = () => AbortSignal.abort();
globalThis.fetch = async () => { throw new Error("timeout"); };
console.warn = () => {};
for (const state of ["installing", "waiting"]) {
  registration[state] = {};
  assert.equal(await checkProfileWorker(), "updating");
  delete registration[state];
}
assert.equal(unregisters, 0);
assert.equal(reloads, 0);
registration.active = {};
assert.equal(await checkProfileWorker(), "reloading");
assert.equal(unregisters, 0);
registration.active = controller;
assert.equal(await checkProfileWorker(), "reloading");
assert.equal(unregisters, 1);
assert.equal(reloads, 2);
`);
});

test("fatal boot failure releases the profile Web Lock so a second tab can enter", async () => {
  await runIsolated(`
import { mock } from "bun:test";
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const { createMemoryLockManager, acquireResourceLock } = await import(root + "sdk/system/locks.ts");
Object.defineProperty(navigator, "locks", { value: createMemoryLockManager() });
mock.module(root + "sdk/platform/browser-page-host.ts", () => ({
  browserPageHost: {},
  showProfileNotice() { throw new Error("unexpected profile notice"); },
  checkProfileWorker: async () => "ready",
  onProfilePageCache: () => () => {},
}));
mock.module(root + "sdk/platform/browser-storage.ts", () => ({
  browserStorage: { session: { get: () => null, delete() {} } },
}));
let handoffs = 0;
mock.module(root + "shell/browser-desktop.ts", () => ({
  boot: async () => { throw new Error("vfs boom"); },
  stopForHandoff: async () => { handoffs++; },
}));
const error = await import(root + "shell/main.ts").catch((e) => e);
assert.equal(error?.message, "vfs boom");
assert.equal(handoffs, 0);
const nextOwner = await acquireResourceLock("yore.profile");
assert.notEqual(nextOwner, null);
await nextOwner.release();
process.exit(0);
`);
});

test("profile page cache releases lock on persist and reloads on restore", async () => {
  await runIsolated(`
import { mock } from "bun:test";
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const { createMemoryLockManager, acquireResourceLock } = await import(root + "sdk/system/locks.ts");
Object.defineProperty(navigator, "locks", { value: createMemoryLockManager() });
let cacheHandlers = null;
let reloads = 0;
mock.module(root + "sdk/platform/browser-page-host.ts", () => ({
  browserPageHost: { reload() { reloads++; } },
  showProfileNotice() { throw new Error("unexpected profile notice"); },
  checkProfileWorker: async () => "ready",
  onProfilePageCache(handlers) {
    cacheHandlers = handlers;
    return () => {};
  },
}));
mock.module(root + "sdk/platform/browser-storage.ts", () => ({
  browserStorage: { session: { get: () => null, delete() {} } },
}));
const { enterBrowserProfile } = await import(root + "shell/browser-profile.ts");
const owner = await enterBrowserProfile();
assert.ok(cacheHandlers);
assert.equal(await acquireResourceLock("yore.profile"), null);
cacheHandlers.onPersist();
await new Promise(resolve => setTimeout(resolve, 0));
const nextOwner = await acquireResourceLock("yore.profile");
assert.notEqual(nextOwner, null);
await nextOwner.release();
owner(async () => { throw new Error("handoff must stay unarmed after release"); });
cacheHandlers.onRestore();
assert.equal(reloads, 1);
process.exit(0);
`);

  await runIsolated(`
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const listeners = new Map();
globalThis.window = {
  addEventListener(type, fn) {
    const set = listeners.get(type) ?? new Set();
    set.add(fn);
    listeners.set(type, set);
  },
  removeEventListener(type, fn) {
    listeners.get(type)?.delete(fn);
  },
};
const dispatch = (type, persisted) => {
  for (const fn of [...(listeners.get(type) ?? [])]) fn({ persisted });
};
const { onProfilePageCache } = await import(root + "sdk/platform/browser-page-host.ts");
let persistedCount = 0;
let restoredCount = 0;
const stop = onProfilePageCache({
  onPersist() { persistedCount++; },
  onRestore() { restoredCount++; },
});
dispatch("pagehide", false);
dispatch("pageshow", false);
assert.equal(persistedCount, 0);
assert.equal(restoredCount, 0);
dispatch("pagehide", true);
dispatch("pageshow", true);
assert.equal(persistedCount, 1);
assert.equal(restoredCount, 1);
stop();
dispatch("pagehide", true);
dispatch("pageshow", true);
assert.equal(persistedCount, 1);
assert.equal(restoredCount, 1);
`);
});
