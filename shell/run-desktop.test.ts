import { expect, test } from "bun:test";

test("desktop handoff waits for fonts and starts sounds and links after reveal", async () => {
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
module("shell/boot-session.ts", {
  runBootSession: async () => { calls.push("login"); },
  revealDesktop: async () => { calls.push("reveal"); },
  reportBootProgress: (label) => { if (label === "Ready") calls.push("ready"); },
});
module("shell/boot.ts", { startDesktop: async () => {
  calls.push("desktop");
  return { dispose() {} };
} });
module("shell/ui-sounds/index.ts", { armUiSounds: () => {
  calls.push("sounds"); return () => {};
} });
module("sdk/system/urls.ts", { dispatchUrl: async () => { calls.push("link"); } });
let fontsReady;
const fonts = new Promise(resolve => { fontsReady = resolve; });
const { runDesktop } = await import(root + "shell/run-desktop.ts");
const boot = runDesktop({ platform: { launchLink: () => "yore://test" }, ownShell() {} }, { bootRevealed: fonts });
await new Promise(resolve => setTimeout(resolve, 0));
assert.deepEqual(calls, ["login", "desktop"]);
fontsReady();
await boot;
assert.deepEqual(calls, ["login", "desktop", "ready", "reveal", "sounds", "link"]);
`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
});
