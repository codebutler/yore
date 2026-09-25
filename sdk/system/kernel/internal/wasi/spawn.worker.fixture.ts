// @ts-nocheck
// Test fixture for the OP.SPAWN end-to-end test: the worker half that calls
// SyncVfsClient.spawn() and sends the result back to the test.
import { SyncVfsClient } from "../../futex.ts";

let client = null;

self.onmessage = (e) => {
  const msg = e.data;
  if (msg && msg.sab) {
    client = new SyncVfsClient(msg.sab, { onGo: () => postMessage("go") });
    return;
  }
  if (msg === "run") {
    try {
      postMessage({ result: runScenario() });
    } catch (err) {
      postMessage({ error: String(err?.stack || err) });
    }
  }
};

// Leading NUL-terminated cwd (#143), then the NUL-separated argv strings.
function makeArgbuf(cwd, ...args) {
  const chunks = [cwd, ...args].map((a) => new TextEncoder().encode(a + "\0"));
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.length;
  }
  return buf;
}

function runScenario() {
  const args = ["grep", "-r", "pattern", "/Home"];
  const argbuf = makeArgbuf("/Home/Documents", ...args);
  // SyncVfsClient.spawn() blocks until the servicer resolves the spawn callback
  const exitCode = client.spawn(argbuf, args.length);
  return { exitCode, argv: args };
}
