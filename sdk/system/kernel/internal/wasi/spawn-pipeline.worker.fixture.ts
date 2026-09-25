// @ts-nocheck
// Test fixture for the OP.SPAWN_PIPELINE end-to-end test: the worker half that
// calls SyncVfsClient.spawnPipeline() and sends the result back to the test.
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

// Build the pipeline buffer format that yore_spawn_pipeline.c would produce:
//   [NUL-terminated cwd] (#143) [int32 LE nstages]
//   for each stage: [int32 LE argc] [NUL-terminated arg0] [NUL-terminated arg1] ...
function makePipelineBuf(stages, cwd = "/Home") {
  const parts = [];

  function le32(n) {
    const b = new Uint8Array(4);
    b[0] = n & 0xff;
    b[1] = (n >> 8) & 0xff;
    b[2] = (n >> 16) & 0xff;
    b[3] = (n >> 24) & 0xff;
    return b;
  }

  function nulStr(s) {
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

function runScenario() {
  const stages = [
    ["ls", "/Home"],
    ["grep", "foo"],
  ];
  const buf = makePipelineBuf(stages, "/Home/Documents");
  const exitCode = client.spawnPipeline(buf, stages.length);
  return { exitCode, stages };
}
