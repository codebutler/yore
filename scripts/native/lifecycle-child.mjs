#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

let addonPath;
let jsOutput;
let nativeOutput;
let mode;
const args = process.argv.slice(2).filter((arg) => arg !== "--");
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--addon" && args[index + 1]) addonPath = resolve(args[++index]);
  else if (args[index] === "--js-out" && args[index + 1]) jsOutput = resolve(args[++index]);
  else if (args[index] === "--native-out" && args[index + 1]) nativeOutput = resolve(args[++index]);
  else if (args[index] === "--mode" && args[index + 1]) mode = args[++index];
  else throw new Error(`Unknown or incomplete option: ${args[index]}`);
}
assert.ok(addonPath && jsOutput && nativeOutput && mode);
await mkdir(dirname(jsOutput), { recursive: true });
const addon = require(addonPath);

if (mode === "gc-before-environment") {
  const createDroppedHost = () => {
    const host = addon.createWindow({
      title: "Yore GC lifecycle probe",
      width: 320,
      height: 220,
      shutdownEvidencePath: nativeOutput,
    });
    host.poll();
    return new WeakRef(host);
  };
  const weakHost = createDroppedHost();
  await Bun.sleep(0);
  let diagnostics;
  for (let attempt = 0; attempt < 40; attempt++) {
    Bun.gc(true);
    await Bun.sleep(10);
    addon.drainFinalizedHosts();
    diagnostics = addon.lifecycleDiagnostics();
    if (diagnostics.activeHostRecords === 0) break;
  }
  const weakReferenceCleared = weakHost.deref() === undefined;
  assert.equal(weakReferenceCleared, true, "Forced GC retained the dropped native host wrapper");
  assert.equal(diagnostics.activeHostRecords, 0, "GC finalizer was not completed and drained");
  const published = diagnostics.finalizerCallbacksPublished;
  assert.ok(published >= 1, "No native host finalizer was published");
  assert.equal(
    diagnostics.finalizerCallbacksCompleted,
    published,
    "Finalizer publication and callback completion diverged",
  );
  await writeFile(jsOutput, `${JSON.stringify({ schema: 1, mode, diagnostics }, null, 2)}\n`);
} else if (mode === "environment-before-finalizer") {
  globalThis.liveNativeHost = addon.createWindow({
    title: "Yore live environment cleanup probe",
    width: 320,
    height: 220,
    shutdownEvidencePath: nativeOutput,
  });
  globalThis.liveNativeHost.poll();
  await writeFile(
    jsOutput,
    `${JSON.stringify(
      {
        schema: 1,
        mode,
        beforeExit: addon.lifecycleDiagnostics(),
        host: globalThis.liveNativeHost.status(),
      },
      null,
      2,
    )}\n`,
  );
} else if (mode === "worker-isolation") {
  const host = addon.createWindow({
    title: "Yore main-environment worker isolation probe",
    width: 320,
    height: 220,
    shutdownEvidencePath: nativeOutput,
  });
  host.poll();
  const worker = new Worker(new URL("./lifecycle-worker.mjs", import.meta.url));
  const workerResult = await new Promise((resolveResult, reject) => {
    const timeout = setTimeout(() => reject(new Error("Worker lifecycle probe timed out")), 2_000);
    worker.onmessage = ({ data }) => {
      clearTimeout(timeout);
      resolveResult(data);
    };
    worker.onerror = (event) => {
      clearTimeout(timeout);
      reject(event.error ?? new Error(event.message));
    };
    worker.postMessage({ addonPath });
  });
  await worker.terminate();
  const mainHostAfterWorkerExit = host.status();
  const diagnostics = addon.lifecycleDiagnostics();
  assert.equal(workerResult.rejected, true);
  assert.equal(workerResult.code, "ERR_NATIVE_HOST_THREAD");
  assert.equal(
    mainHostAfterWorkerExit.visible,
    true,
    "Worker cleanup affected the main environment host",
  );
  assert.equal(diagnostics.activeHostRecords, 1);
  host.dispose();
  await writeFile(
    jsOutput,
    `${JSON.stringify(
      { schema: 1, mode, workerResult, mainHostAfterWorkerExit, diagnostics },
      null,
      2,
    )}\n`,
  );
} else {
  throw new Error(`Unknown lifecycle child mode: ${mode}`);
}
