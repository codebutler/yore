// Test fixture (NOT a *.test.js, so the bun runner ignores it): the worker
// half of the futex bridge end-to-end test. It builds a SyncVfsClient over the
// shared buffer and runs a scenario of *synchronous* VFS calls — each blocks on
// Atomics.wait while the main thread services it — then posts the results back.
// This is exactly how a wasm32-wasi program will see the filesystem.
import { SyncVfsClient } from "./futex.ts";
import { VfsError } from "./internal/wasi/sync-vfs.ts";

let fs: SyncVfsClient | null = null;
let home = "";
const dec = new TextDecoder();
const enc = new TextEncoder();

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
    fs = new SyncVfsClient(msg.sab, {
      onGo: () => {
        postMessage("go");
      },
    });
    return;
  }
  if (msg === "run") {
    try {
      if (!fs) throw new Error("Fixture filesystem has not been initialized");
      postMessage({ result: runScenario(fs) });
    } catch (err) {
      postMessage({ error: err instanceof Error ? err.stack || String(err) : String(err) });
    }
  }
};

export type ScenarioResult = ReturnType<typeof runScenario>;

function runScenario(fs: SyncVfsClient) {
  const homeStat = fs.stat(home);
  const names = fs.list(home).map((d) => `${d.name}:${d.type}`);

  // Unknown-working-set walk: read every file we discover at runtime (the
  // find/grep -r case prefetch can't serve). Proves reads are lazy + live.
  const files: Record<string, string> = {};
  for (const d of fs.list(home)) {
    if (d.type === "file") files[d.name] = dec.decode(fs.read(`${home}/${d.name}`, 0));
  }

  const wrote = fs.write(`${home}/new.txt`, 0, enc.encode("written"));
  const newReadBack = dec.decode(fs.read(`${home}/new.txt`, 0));

  fs.mkdir(`${home}/sub`);
  const afterMkdir = fs
    .list(home)
    .map((d) => d.name)
    .sort();

  fs.remove(`${home}/new.txt`);
  const afterRemoveStat = fs.stat(`${home}/new.txt`);

  let readErr: string;
  let mkdirErr: string;
  try {
    fs.read(`${home}/nope`);
    readErr = "no-throw";
  } catch (err) {
    readErr = err instanceof VfsError ? err.code : String(err);
  }
  try {
    fs.mkdir(home);
    mkdirErr = "no-throw";
  } catch (err) {
    mkdirErr = err instanceof VfsError ? err.code : String(err);
  }
  return {
    homeStat,
    names,
    files,
    wrote,
    newReadBack,
    afterMkdir,
    afterRemoveStat,
    readErr,
    mkdirErr,
  };
}
