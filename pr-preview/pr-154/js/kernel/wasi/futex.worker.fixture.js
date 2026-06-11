// @ts-nocheck
// Test fixture (NOT a *.test.js, so the bun runner ignores it): the worker
// half of the futex bridge end-to-end test. It builds a SyncVfsClient over the
// shared buffer and runs a scenario of *synchronous* VFS calls — each blocks on
// Atomics.wait while the main thread services it — then posts the results back.
// This is exactly how a wasm32-wasi program will see the filesystem.
import { SyncVfsClient } from "./futex.js";

let fs = null;
const dec = new TextDecoder();
const enc = new TextEncoder();

self.onmessage = (e) => {
  const msg = e.data;
  if (msg && msg.sab) {
    fs = new SyncVfsClient(msg.sab, { onGo: () => postMessage("go") });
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

function runScenario() {
  const out = {};
  out.homeStat = fs.stat("/Home");
  out.names = fs.list("/Home").map((d) => `${d.name}:${d.type}`);

  // Unknown-working-set walk: read every file we discover at runtime (the
  // find/grep -r case prefetch can't serve). Proves reads are lazy + live.
  out.files = {};
  for (const d of fs.list("/Home")) {
    if (d.type === "file") out.files[d.name] = dec.decode(fs.read(`/Home/${d.name}`, 0));
  }

  out.wrote = fs.write("/Home/new.txt", 0, enc.encode("written"));
  out.newReadBack = dec.decode(fs.read("/Home/new.txt", 0));

  fs.mkdir("/Home/sub");
  out.afterMkdir = fs
    .list("/Home")
    .map((d) => d.name)
    .sort();

  fs.remove("/Home/new.txt");
  out.afterRemoveStat = fs.stat("/Home/new.txt");

  try {
    fs.read("/Home/nope");
    out.readErr = "no-throw";
  } catch (err) {
    out.readErr = err.code;
  }
  try {
    fs.mkdir("/Home");
    out.mkdirErr = "no-throw";
  } catch (err) {
    out.mkdirErr = err.code;
  }
  return out;
}
