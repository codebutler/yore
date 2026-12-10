import { expect, test } from "bun:test";

// Run inside an isolated subprocess because instrumentGeckoSessions wraps
// globalThis.Worker and populates globalThis.geckoProbe* hooks.
const probeScript = String.raw`
import { strict as assert } from "node:assert";
import { instrumentGeckoSessions } from "./scripts/e2e/gecko-probe-setup.mjs";

class FakeWorker extends EventTarget {
  posted = [];
  constructor(url, options) {
    super();
    this.url = String(url);
    this.options = options;
  }
  postMessage(message) {
    this.posted.push(message);
  }
  emit(data) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
  terminate() {}
}

globalThis.Worker = FakeWorker;
globalThis.document = { querySelectorAll: () => [] };
instrumentGeckoSessions({ env: { TEST_FLAG: "1" }, nojit: true });

const w = new Worker("/gecko-worker.ts", { type: "module", name: "gecko-session" });
const engine = globalThis.geckoProbeEngine;
assert.ok(engine, "geckoProbeEngine attached");

// Boot sets env + displayPaced.
w.postMessage({ type: "boot", env: { GECKO_NOWASMJIT: "0" }, displayPaced: true });
assert.equal(engine.displayPaced, true);
assert.equal(engine.opts.env.TEST_FLAG, "1");
assert.equal(engine.opts.env.GECKO_NOWASMJIT, "1");

// Ready, frames, resize, and context-menu event.
w.emit({ type: "ready", themeAssetBase: null });
assert.equal(engine.cmd, true);
w.emit({ type: "frame" });
w.emit({ type: "frame" });
assert.equal(engine.presents, 2);

w.postMessage({ type: "cmd", id: 1, op: "resize", args: [640, 480] });
assert.equal(engine.resizes, 1);

w.emit({ type: "event", event: { name: "context-menu", info: { linkUrl: "https://a.test" } } });
assert.equal(
  globalThis.geckoProbeCallbacks.some((c) => c.name === "onContextMenu"),
  true,
);

// evalChrome round-trip through synthetic cmd id.
const evalPromise = engine.evalChrome("document.title");
const evalCmd = w.posted.find((m) => m.type === "cmd" && m.op === "eval");
assert.ok(evalCmd, "eval command posted");
w.emit({ type: "done", id: evalCmd.id, value: "Probe Title" });
assert.equal(await evalPromise, "Probe Title");

// Picker tracking + streamProbeStats + injected failure.
globalThis.streamProbeStats = { calls: 0, maxReplyBytes: 0, maxActive: 0, active: 0 };
w.emit({ type: "call", id: 10, method: "picker", args: [{}] });
w.postMessage({
  type: "reply",
  id: 10,
  value: { files: [{ name: "a.bin", source: { remote: 42, size: 128 } }] },
});
assert.equal(engine.pickers.has(42), true);

w.emit({ type: "call", id: 11, method: "picker-read", args: [42, 0, 64] });
w.postMessage({ type: "reply", id: 11, value: new Uint8Array(64) });
assert.equal(globalThis.streamProbeStats.calls, 1);
assert.equal(globalThis.streamProbeStats.maxReplyBytes, 64);
assert.equal(globalThis.streamProbeStats.active, 0);

globalThis.streamProbeFailAtCall = 2;
w.emit({ type: "call", id: 12, method: "picker-read", args: [42, 64, 64] });
w.postMessage({ type: "reply", id: 12, value: new Uint8Array(64) });
const failedReply = w.posted.at(-1);
assert.equal(failedReply.type, "reply");
assert.equal(failedReply.id, 12);
assert.ok(typeof failedReply.error === "string");

w.emit({ type: "call", id: 13, method: "picker-close", args: [42] });
assert.equal(engine.pickers.size, 0);

w.postMessage({ type: "quit" });
assert.equal(engine.destroyed, true);
console.log("OK");
`;

test("gecko-probe-setup instruments worker-hosted gecko-session protocol cleanly", async () => {
  const child = Bun.spawn([process.execPath, "--eval", probeScript], {
    cwd: new URL("../..", import.meta.url).pathname,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect(stderr).toBe("");
  expect(exitCode).toBe(0);
  expect(stdout.trim()).toBe("OK");
});
