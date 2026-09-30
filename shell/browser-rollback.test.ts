import { expect, test } from "bun:test";

const root = new URL("../", import.meta.url).pathname;

async function runIsolated(source: string) {
  const child = Bun.spawn([process.execPath, "--eval", source], { stdout: "pipe", stderr: "pipe" });
  const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
}

for (const stage of ["host", "styles", "runtime", "cleanup"]) {
  test(`browser acquisition rolls back ${stage} failure without losing the original error`, async () => {
    await runIsolated(`
import { mock } from "bun:test";
import { strict as assert } from "node:assert";
const root = ${JSON.stringify(root)};
const stage = ${JSON.stringify(stage)};
const calls = [];
const original = new Error(stage + " failed");
const module = (path, exports) => mock.module(root + path, () => exports);
module("sdk/platform/renderer/dom-bootstrap.ts", { bootstrapDomUi: () => {
  if (stage === "host") throw original;
  return { environment: {}, loadCanvasKit: () => {}, scrollY: () => 0, dispose: () => {
    calls.push("host");
    if (stage === "cleanup") throw new Error("host cleanup failed");
  } };
} });
module("sdk/platform/renderer/dom-styles.ts", { installDomStyles: () => {
  if (stage === "styles") throw original;
} });
module("sdk/platform/window.ts", { desktopRoot: () => {} });
module("sdk/system/windows/internal/browser-window-mounts.ts", { browserWindowRoot: () => ({}) });
module("sdk/system/files/internal/browser-files.ts", { vfs: {} });
module("sdk/platform/lifecycle.ts", { onPageHide: () => {} });
module("shell/desktop-runtime.ts", { createDesktopRuntime: async () => { throw original; } });
module("shell/bootstrap-files.ts", { releaseBrowserFiles: () => {
  calls.push("files");
  if (stage === "cleanup") throw new Error("files cleanup failed");
} });
const error = await import(root + "shell/bootstrap-ui.ts").catch(error => error);
assert.deepEqual(calls, stage === "host" ? ["files"] : ["files", "host"]);
if (stage === "cleanup") {
  assert.equal(error.errors[0], original);
  assert.deepEqual(error.errors.slice(1).map(e => e.message), ["files cleanup failed", "host cleanup failed"]);
} else assert.equal(error, original);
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
for (const path of ["shell/bootstrap-storage.ts", "shell/bootstrap-files.ts", "shell/bootstrap-identity.ts",
  "shell/bsod.ts", "sdk/system/environment/internal/mobile.ts", "shell/long-press.ts", "shell/bootstrap-meta.ts",
  "sdk/system/appearance/internal/accent-prefs.ts", "sdk/system/keyboard.ts", "sdk/system/appearance/internal/anim-speed.ts"])
  module(path, {});
let finishDispose;
const pending = new Promise(resolve => { finishDispose = resolve; });
let stopShell;
module("shell/bootstrap-ui.ts", { desktopUi: {
  environment: {}, apps: {}, windows: {}, vfs: {},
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
module("sdk/platform/cursor-paths.ts", { installCursorPaths: () => {} });
module("sdk/platform/system-info.ts", { isApplePlatform: () => false });
module("sdk/gui/shortcuts.ts", { setShortcutPlatform: () => {} });
module("sdk/platform/renderer/base-styles.ts", { installDocumentBaseSheets: () => {} });
module("shell/cyber-fx/index.ts", { armCyberSounds: () => {}, releaseBootOpenCues: () => {} });
module("sdk/system/urls.ts", { consumeLinkOnBoot: () => {} });
module("shell/link-opener.ts", { installLinkOpener: () => {} });
module("shell/boot-session.ts", {
  mountBootCurtain: () => {},
  runBootSession: async () => { calls.push("session"); if (stage === "session") throw original; },
  revealDesktop: async () => { calls.push("reveal"); if (stage === "reveal") throw original; },
});
module("sdk/system/files/internal/boot.ts", { init: async () => {
  calls.push("vfs"); if (stage === "vfs") throw original;
} });
module("sdk/platform/renderer/desktop-bootstrap.ts", { installFontReadyReveal: () => {} });
let settled = false;
const loading = import(root + "shell/main.ts").catch(error => { settled = true; return error; });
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
