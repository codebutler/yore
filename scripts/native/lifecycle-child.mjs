#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { z } from "zod";
import { admitNativeHostAddon, nativeHostWeakReference } from "./native-host-addon.mjs";
const workerResultSchema = z.discriminatedUnion("rejected", [
  z.object({ rejected: z.literal(false) }),
  z.object({ rejected: z.literal(true), code: z.string(), message: z.string() }),
]);
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** @type {string|undefined} */
let addonPath;
/** @type {string|undefined} */
let jsOutput;
/** @type {string|undefined} */
let nativeOutput;
/** @type {string|undefined} */
let mode;
const args = process.argv.slice(2).filter((arg) => arg !== "--");
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--addon" && args[index + 1]) addonPath = resolve(args[++index]);
  else if (args[index] === "--js-out" && args[index + 1]) jsOutput = resolve(args[++index]);
  else if (args[index] === "--native-out" && args[index + 1]) nativeOutput = resolve(args[++index]);
  else if (args[index] === "--mode" && args[index + 1]) mode = args[++index];
  else throw new Error(`Unknown or incomplete option: ${String(args[index])}`);
}
assert.ok(addonPath && jsOutput && nativeOutput && mode);
await mkdir(dirname(jsOutput), { recursive: true });
const addon = admitNativeHostAddon(createRequire(import.meta.url)(addonPath));

if (mode === "gc-before-environment") {
  const createDroppedHost = () => {
    const host = addon.createWindow({
      title: "Yore GC lifecycle probe",
      width: 320,
      height: 220,
      shutdownEvidencePath: nativeOutput,
    });
    host.poll();
    return nativeHostWeakReference(host);
  };
  const weakHost = createDroppedHost();
  await Bun.sleep(0);
  /** @type {ReturnType<typeof addon.lifecycleDiagnostics>|undefined} */
  let diagnostics;
  for (let attempt = 0; attempt < 40; attempt++) {
    Bun.gc(true);
    await Bun.sleep(10);
    addon.drainFinalizedHosts();
    diagnostics = addon.lifecycleDiagnostics();
    if (diagnostics.activeHostRecords === 0) break;
  }
  assert.ok(diagnostics, "GC lifecycle diagnostics are absent");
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
  const liveHost = addon.createWindow({
    title: "Yore live environment cleanup probe",
    width: 320,
    height: 220,
    shutdownEvidencePath: nativeOutput,
  });
  assert.ok(
    Reflect.set(globalThis, "liveNativeHost", liveHost),
    "Cannot retain the native environment-cleanup fixture",
  );
  liveHost.poll();
  await writeFile(
    jsOutput,
    `${JSON.stringify(
      {
        schema: 1,
        mode,
        beforeExit: addon.lifecycleDiagnostics(),
        host: liveHost.status(),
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
  /** @type {Promise<z.infer<typeof workerResultSchema>>} */
  const workerResultPromise = new Promise((resolveResult, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("Worker lifecycle probe timed out"));
    }, 2_000);
    worker.onmessage = ({ data }) => {
      clearTimeout(timeout);
      const parsed = workerResultSchema.safeParse(data);
      if (parsed.success) resolveResult(parsed.data);
      else reject(parsed.error);
    };
    worker.onerror = (event) => {
      clearTimeout(timeout);
      /** @type {unknown} */
      const failure = event.error;
      reject(failure instanceof Error ? failure : new Error(event.message, { cause: failure }));
    };
    worker.postMessage({ addonPath });
  });
  const workerResult = await workerResultPromise;
  worker.terminate();
  await Promise.resolve();
  const mainHostAfterWorkerExit = host.status();
  const diagnostics = addon.lifecycleDiagnostics();
  assert.ok(workerResult.rejected);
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
