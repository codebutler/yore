#!/usr/bin/env bun
import assert from "node:assert/strict";
import { z } from "zod";
const jsEvidenceSchema = z.looseObject({
  diagnostics: z.looseObject({ activeHostRecords: z.number() }).optional(),
  workerResult: z.looseObject({ code: z.string() }).optional(),
  mainHostAfterWorkerExit: z.looseObject({ visible: z.boolean() }).optional(),
});
// LifecycleEvidenceLocked in sdk/platform/native/macos-host/addon.mm.
const nativeEvidenceSchema = z.looseObject({
  cleanupHookRan: z.boolean(),
  cleanupHookMainThread: z.boolean(),
  cleanupHookHosts: z.number(),
  cleanupHookDisposals: z.number(),
  ordering: z.array(z.string()),
});
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

let addonPath = "/private/tmp/yore-native-host/macos-host.node";
let output = "/private/tmp/yore-native-host/lifecycle.json";
const args = process.argv.slice(2).filter((arg) => arg !== "--");
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--addon" && args[index + 1]) addonPath = resolve(args[++index]);
  else if (args[index] === "--out" && args[index + 1]) output = resolve(args[++index]);
  else throw new Error(`Unknown or incomplete option: ${String(args[index])}`);
}

const root = dirname(output);
await mkdir(root, { recursive: true });
const childScript = fileURLToPath(new URL("./lifecycle-child.mjs", import.meta.url));
const modes = ["gc-before-environment", "environment-before-finalizer", "worker-isolation"];
const records = [];

for (const mode of modes) {
  const jsOutput = resolve(root, `${mode}.js.json`);
  const nativeOutput = resolve(root, `${mode}.native.json`);
  for (const path of [jsOutput, nativeOutput]) {
    await unlink(path).catch((/** @type {unknown} */ error) => {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    });
  }
  const child = Bun.spawn(
    [
      process.execPath,
      childScript,
      "--mode",
      mode,
      "--addon",
      addonPath,
      "--js-out",
      jsOutput,
      "--native-out",
      nativeOutput,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const stdoutPromise = new Response(child.stdout).text();
  const stderrPromise = new Response(child.stderr).text();
  const watchdogMilliseconds = 8_000;
  const outcome = await Promise.race([
    child.exited.then((exitCode) => ({ kind: /** @type {const} */ ("exit"), exitCode })),
    Bun.sleep(watchdogMilliseconds).then(() => ({ kind: /** @type {const} */ ("timeout") })),
  ]);
  if (outcome.kind === "timeout") {
    child.kill("SIGKILL");
    await child.exited;
  }
  const stdout = await stdoutPromise;
  const stderr = await stderrPromise;
  assert.ok(outcome.kind !== "timeout", `${mode} exceeded the external child watchdog`);
  assert.equal(outcome.exitCode, 0, `${mode} failed:\n${stderr}${stdout}`);
  const jsEvidence = jsEvidenceSchema.parse(JSON.parse(await readFile(jsOutput, "utf8")));
  const nativeEvidence = nativeEvidenceSchema.parse(
    JSON.parse(await readFile(nativeOutput, "utf8")),
  );
  assert.equal(nativeEvidence.cleanupHookRan, true, `${mode} did not run its cleanup hook`);
  assert.equal(
    nativeEvidence.cleanupHookMainThread,
    true,
    `${mode} cleanup was not on main thread`,
  );
  records.push({
    mode,
    watchdog: { timeoutMilliseconds: watchdogMilliseconds, fired: false },
    jsEvidence,
    nativeEvidence,
  });
}

const gc = records.find((record) => record.mode === "gc-before-environment");
assert.ok(gc?.jsEvidence.diagnostics, "GC lifecycle evidence missing");
assert.equal(gc.jsEvidence.diagnostics.activeHostRecords, 0);
assert.ok(gc.nativeEvidence.ordering.includes("cleanup-start-main"));
const live = records.find((record) => record.mode === "environment-before-finalizer");
assert.ok(live, "Live-environment lifecycle evidence missing");
assert.ok(live.nativeEvidence.cleanupHookHosts >= 1);
assert.ok(live.nativeEvidence.cleanupHookDisposals >= 1);
assert.ok(live.nativeEvidence.ordering.includes("cleanup-dispose:1"));
const worker = records.find((record) => record.mode === "worker-isolation");
assert.ok(
  worker?.jsEvidence.workerResult && worker.jsEvidence.mainHostAfterWorkerExit,
  "Worker lifecycle evidence missing",
);
assert.equal(worker.jsEvidence.workerResult.code, "ERR_NATIVE_HOST_THREAD");
assert.equal(worker.jsEvidence.mainHostAfterWorkerExit.visible, true);

const evidence = {
  schema: 1,
  addonPath,
  ownership:
    "Each napi_env owns an independent ref-counted registry. Cleanup retires resources; the wrap finalizer owns HostState deletion.",
  records,
};
await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
