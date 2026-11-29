// Test fixture for the OP.SPAWN_PIPELINE end-to-end test: the worker half that
// calls SyncVfsClient.spawnPipeline() and sends the result back to the test.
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

// Build the pipeline buffer format that yore_spawn_pipeline.c would produce:
//   [NUL-terminated cwd] (#143) [int32 LE nstages]
//   for each stage: [int32 LE argc] [NUL-terminated arg0] [NUL-terminated arg1] ...
function makePipelineBuf(stages: string[][], cwd: string) {
  const parts = [];

  function le32(n: number) {
    const b = new Uint8Array(4);
    b[0] = n & 0xff;
    b[1] = (n >> 8) & 0xff;
    b[2] = (n >> 16) & 0xff;
    b[3] = (n >> 24) & 0xff;
    return b;
  }

  function nulStr(s: string) {
    const enc = new TextEncoder();
    const b = new Uint8Array(s.length + 1);
    b.set(enc.encode(s));
    b[s.length] = 0;
    return b;
  }

  parts.push(nulStr(cwd)); // leading cwd field (#143)
  parts.push(le32(stages.length));
  for (const argv of stages) {
    parts.push(le32(argv.length));
    for (const a of argv) parts.push(nulStr(a));
  }

  const total = parts.reduce((n, p) => n + p.length, 0);
  const buf = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    buf.set(p, off);
    off += p.length;
  }
  return buf;
}

export type ScenarioResult = ReturnType<typeof runScenario>;

function runScenario(client: SyncVfsClient) {
  const stages = [
    ["ls", home],
    ["grep", "foo"],
  ];
  const buf = makePipelineBuf(stages, `${home}/Documents`);
  const exitCode = client.spawnPipeline(buf, stages.length);
  return { exitCode, stages };
}
