#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { closeSync, fstatSync, openSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Worker } from "node:worker_threads";

const options = { addon: "", evidence: "", terminalHoldMilliseconds: 0 };
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--addon" && args[index + 1]) options.addon = resolve(args[++index]);
  else if (args[index] === "--evidence" && args[index + 1])
    options.evidence = resolve(args[++index]);
  else if (args[index] === "--terminal-hold-ms" && args[index + 1])
    options.terminalHoldMilliseconds = Number(args[++index]);
  else throw new Error(`Unknown or incomplete option: ${args[index]}`);
}
assert.ok(options.addon, "--addon is required");
assert.ok(options.evidence.startsWith("/private/tmp/"), "Evidence must stay beneath /private/tmp");
assert.ok(
  Number.isSafeInteger(options.terminalHoldMilliseconds) &&
    options.terminalHoldMilliseconds >= 0 &&
    options.terminalHoldMilliseconds <= 2000,
  "Terminal hold must be an integer from 0 through 2000",
);

const startedAt = performance.now();
let transport;
let heartbeat = 0n;
let helloReceived = false;
let helloAckSent = false;
let repeatedOpenCode = null;
let workerOpenResult = null;
let preAckHeartbeatCode = null;
let repeatedAckCode = null;
let reusedDescriptor = null;
let reusedDescriptorPreserved = false;
let closeOnExec = false;

async function writeEvidence(classification, extra = {}) {
  const evidence = {
    schema: 1,
    classification,
    pid: process.pid,
    parentPid: process.ppid,
    elapsedMilliseconds: Math.round(performance.now() - startedAt),
    heartbeat: Number(heartbeat),
    helloReceived,
    helloAckSent,
    ownership: {
      repeatedOpenCode,
      workerOpenResult,
      reusedDescriptor,
      reusedDescriptorPreserved,
      closeOnExec,
    },
    ordering: { preAckHeartbeatCode, repeatedAckCode },
    ...extra,
  };
  await mkdir(dirname(options.evidence), { recursive: true });
  const temporary = `${options.evidence}.tmp-${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(evidence, null, 2)}\n`);
  await rename(temporary, options.evidence);
}

async function checkWorkerContention() {
  const workerPath = new URL("./helper-phase1-worker.mjs", import.meta.url);
  const worker = new Worker(workerPath, { workerData: { addonPath: options.addon } });
  const message = await new Promise((accept, reject) => {
    const timeout = setTimeout(() => reject(new Error("Worker contention check timed out")), 2000);
    worker.once("message", (value) => {
      clearTimeout(timeout);
      accept(value);
    });
    worker.once("error", reject);
  });
  await worker.terminate();
  return message;
}

try {
  const require = createRequire(import.meta.url);
  const addon = require(options.addon);
  transport = addon.openPhase1Transport();

  reusedDescriptor = openSync("/dev/null", "r");
  const before = fstatSync(reusedDescriptor);
  try {
    addon.openPhase1Transport();
  } catch (error) {
    repeatedOpenCode = error?.code ?? null;
  }
  const after = fstatSync(reusedDescriptor);
  reusedDescriptorPreserved = before.dev === after.dev && before.ino === after.ino;
  closeSync(reusedDescriptor);
  assert.equal(repeatedOpenCode, "ERR_NATIVE_HELPER_CLAIMED");
  assert.equal(reusedDescriptorPreserved, true);

  workerOpenResult = await checkWorkerContention();
  assert.deepEqual(workerOpenResult.opened, false);
  assert.equal(workerOpenResult.code, "ERR_NATIVE_HELPER_THREAD");

  const deadline = startedAt + 8000;
  let nextHeartbeatAt = Number.POSITIVE_INFINITY;
  let done = false;
  while (!done && performance.now() < deadline) {
    const events = transport.poll();
    for (const event of events) {
      if (event.type === "hello") {
        assert.equal(helloReceived, false, "Hello must be unique");
        helloReceived = true;
        try {
          transport.sendHeartbeat(1n, 1n);
        } catch (error) {
          preAckHeartbeatCode = error?.code ?? null;
        }
        assert.equal(preAckHeartbeatCode, "ERR_NATIVE_HELPER_STATE");
        transport.sendHelloAck();
        helloAckSent = true;
        try {
          transport.sendHelloAck();
        } catch (error) {
          repeatedAckCode = error?.code ?? null;
        }
        assert.equal(repeatedAckCode, "ERR_NATIVE_HELPER_STATE");
        closeOnExec = transport.status().closeOnExec;
        assert.equal(closeOnExec, true);
        await writeEvidence("handshake", { cleanupMode: "active-transport" });
        nextHeartbeatAt = performance.now();
      } else if (event.type === "shutdown-request") {
        assert.equal(helloAckSent, true);
        transport.sendShutdownAck(heartbeat);
        const cleanupMode =
          options.terminalHoldMilliseconds > 0
            ? "explicit-dispose-before-terminal-hold"
            : "napi-env-cleanup";
        await writeEvidence("graceful-shutdown", {
          shutdownReason: event.reason,
          cleanupMode,
          terminalHoldMilliseconds: options.terminalHoldMilliseconds,
        });
        if (options.terminalHoldMilliseconds > 0) {
          transport.dispose();
          await Bun.sleep(options.terminalHoldMilliseconds);
        }
        done = true;
      } else if (event.type === "eof") {
        await writeEvidence("parent-eof", { cleanupMode: "explicit-dispose-after-eof" });
        transport.dispose();
        done = true;
      } else if (event.type === "protocol-error") {
        throw new Error(`Helper reported protocol error ${event.code}`);
      }
    }
    if (!done && helloAckSent && performance.now() >= nextHeartbeatAt) {
      heartbeat++;
      transport.sendHeartbeat(heartbeat, BigInt(Math.round(performance.now() * 1_000_000)));
      nextHeartbeatAt += 20;
    }
    if (!done) await Bun.sleep(5);
  }
  if (!done) throw new Error("Phase-1 child deadline expired");
} catch (error) {
  try {
    await writeEvidence("child-error", {
      errorCode: error?.code ?? null,
      errorMessage: String(error?.stack ?? error),
    });
  } catch {}
  try {
    transport?.dispose();
  } catch {}
  throw error;
}
