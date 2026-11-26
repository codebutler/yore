// Test fixture for the OP.SPAWN end-to-end test: the worker half that calls
// SyncVfsClient.spawn() and sends the result back to the test.
import { SyncVfsClient } from "../../futex.ts";

let client: SyncVfsClient | null = null;
let home = "";

self.onmessage = (e: MessageEvent<unknown>) => {
  const msg = e.data;
  if (
    typeof msg === "object" &&
    msg !== null &&
    "sab" in msg &&
    msg.sab instanceof SharedArrayBuffer
  ) {
    // The test names the folder its filesystem serves as home.
    if ("home" in msg && typeof msg.home === "string") home = msg.home;
    client = new SyncVfsClient(msg.sab, {
      onGo: () => {
        postMessage("go");
      },
    });
    return;
  }
  if (msg === "run") {
    try {
      if (!client) throw new Error("Fixture filesystem has not been initialized");
      postMessage({ result: runScenario(client) });
    } catch (err) {
      postMessage({ error: err instanceof Error ? err.stack || String(err) : String(err) });
    }
  }
};

// Leading NUL-terminated cwd (#143), then the NUL-separated argv strings.
function makeArgbuf(cwd: string, ...args: string[]) {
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

export type ScenarioResult = ReturnType<typeof runScenario>;

function runScenario(client: SyncVfsClient) {
  const args = ["grep", "-r", "pattern", home];
  const argbuf = makeArgbuf(`${home}/Documents`, ...args);
  // SyncVfsClient.spawn() blocks until the servicer resolves the spawn callback
  const exitCode = client.spawn(argbuf, args.length);
  return { exitCode, argv: args };
}
