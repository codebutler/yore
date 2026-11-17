#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { admitNativeHostAddon } from "./native-host-addon.mjs";
/** @typedef {ReturnType<ReturnType<typeof admitNativeHostAddon>["createWindow"]>} Host */
/** @typedef {{cycle:number,heartbeats?:number,beforeDispose?:ReturnType<Host["status"]>,events?:ReturnType<Host["poll"]>,afterDispose?:ReturnType<Host["status"]>}} CycleEvidence */
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

let addonPath = "/private/tmp/yore-native-host/macos-host.node";
let holdMilliseconds = 0;
const args = process.argv.slice(2).filter((arg) => arg !== "--");
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--addon" && args[index + 1]) addonPath = resolve(args[++index]);
  else if (args[index] === "--hold-ms" && args[index + 1]) holdMilliseconds = Number(args[++index]);
  else throw new Error(`Unknown or incomplete option: ${String(args[index])}`);
}
assert.ok(Number.isFinite(holdMilliseconds) && holdMilliseconds >= 0);
const addon = admitNativeHostAddon(createRequire(import.meta.url)(addonPath));

let injectedFailure = "";
try {
  addon.createWindow({ simulateCreateFailure: true });
} catch (error) {
  /** @type {unknown} */
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : "";
  if (typeof code !== "string")
    throw new Error("Native addon failure code is not a string", { cause: error });
  injectedFailure = `${code}:${error instanceof Error ? error.message : String(error)}`;
}
assert.match(injectedFailure, /ERR_NATIVE_HOST_CREATE_INJECTED/);

const startedAt = performance.now();
const startedCpu = process.cpuUsage();
/** @type {CycleEvidence[]} */
const cycles = [];
for (let cycle = 0; cycle < 3; cycle++) {
  /** @type {Host | undefined} */
  let host;
  let heartbeats = 0;
  let closeRequested = false;
  let closed = false;
  const isClosed = () => closed;
  /** @type {ReturnType<Host["poll"]>} */
  const events = [];
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let heartbeat;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let poller;
  /** @type {CycleEvidence} */
  const cycleEvidence = { cycle: cycle + 1 };
  try {
    host = addon.createWindow({
      title: `Yore native host probe ${String(cycle + 1)}`,
      width: 480,
      height: 320,
    });
    const activeHost = host;
    assert.deepEqual(activeHost.status().mainThread, true);
    assert.throws(() => {
      activeHost.resize(Number.NaN, 320);
    }, /finite values/);
    const pixel = new Uint8Array([0, 0, 0, 255]);
    assert.throws(() => {
      activeHost.presentBgra(pixel, Number.NaN, 1, 4);
    }, /Invalid BGRA/);
    assert.throws(() => {
      activeHost.presentBgra(pixel, 1.5, 1, 4);
    }, /Invalid BGRA/);
    assert.throws(() => {
      activeHost.presentBgra(pixel, -1, 1, 4);
    }, /Invalid BGRA/);
    assert.throws(() => {
      activeHost.presentBgra(pixel, 1, 1, 3);
    }, /short row/);
    assert.throws(() => {
      activeHost.presentBgra(pixel, 1, 2, 4);
    }, /shorter/);
    heartbeat = setInterval(() => heartbeats++, 20);
    poller = setInterval(() => {
      for (const event of activeHost.poll()) {
        events.push(event);
        if (event.type === "close-request") {
          closeRequested = true;
          activeHost.acceptClose();
        } else if (event.type === "closed") {
          closed = true;
        }
      }
    }, 8);
    await Bun.sleep(180);
    activeHost.resize(520 + cycle * 10, 350 + cycle * 10);
    await Bun.sleep(cycle === 0 ? Math.max(220, holdMilliseconds) : 220);
    activeHost.requestClose();
    const closeDeadline = performance.now() + 2_000;
    while (!isClosed() && performance.now() < closeDeadline) await Bun.sleep(10);
    assert.ok(heartbeats >= 5, "Bun timers must continue while AppKit events are pumped");
    assert.ok(
      events.some((event) => event.type === "viewport"),
      "missing native viewport value",
    );
    assert.ok(
      events.some((event) => event.type === "frame-due"),
      "missing display-link frame value",
    );
    assert.ok(
      events.some((event) => event.type === "focus"),
      "missing native focus value",
    );
    assert.ok(closeRequested, "missing close request value");
    assert.ok(closed, "missing closed value");
    const beforeDispose = activeHost.status();
    Object.assign(cycleEvidence, { heartbeats, beforeDispose, events });
    cycles.push(cycleEvidence);
  } finally {
    if (poller) clearInterval(poller);
    if (heartbeat) clearInterval(heartbeat);
    if (host) {
      host.dispose();
      host.dispose();
      assert.equal(host.status().disposed, true);
      assert.deepEqual(host.poll(), []);
      await Bun.sleep(60);
      assert.deepEqual(host.poll(), []);
      assert.equal(host.status().displayCallbacksAfterStop, 0);
      cycleEvidence.afterDispose = host.status();
    }
  }
}
const elapsedMilliseconds = performance.now() - startedAt;
const cpu = process.cpuUsage(startedCpu);
const cpuMilliseconds = (cpu.user + cpu.system) / 1_000;
const cpuRatio = cpuMilliseconds / elapsedMilliseconds;
assert.ok(cpuRatio < 0.65, `bounded polling consumed excessive CPU (${cpuRatio.toFixed(3)})`);
const evidence = {
  schema: 1,
  classification: {
    appKitWindowLifecycle: "native-real",
    resizeAndCloseOperations: "programmatic-native",
    physicalPointerAndKeyInput: "unavailable-not-exercised",
  },
  limits: { pollIntervalMilliseconds: 8, pumpMilliseconds: 2, pumpEventCount: 64 },
  injectedFailure,
  elapsedMilliseconds,
  cpuMilliseconds,
  cpuRatio,
  cycles,
};
await mkdir("/private/tmp/yore-native-host", { recursive: true });
await writeFile(
  "/private/tmp/yore-native-host/window-probe.json",
  `${JSON.stringify(evidence, null, 2)}\n`,
);
console.log(JSON.stringify(evidence, null, 2));
