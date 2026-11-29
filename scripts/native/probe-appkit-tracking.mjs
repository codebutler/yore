#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { z } from "zod";
import { admitNativeHostAddon } from "./native-host-addon.mjs";
/** @import {NativeHostViewport} from "./native-host-addon.mjs" */
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

let addonPath = "/private/tmp/yore-native-host/macos-host.node";
let output = "/private/tmp/yore-native-host/appkit-tracking.json";
let holdMilliseconds = 350;
let childMode = false;
const args = process.argv.slice(2).filter((arg) => arg !== "--");
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--addon" && args[index + 1]) addonPath = resolve(args[++index]);
  else if (args[index] === "--out" && args[index + 1]) output = resolve(args[++index]);
  else if (args[index] === "--hold-ms" && args[index + 1]) holdMilliseconds = Number(args[++index]);
  else if (args[index] === "--child") childMode = true;
  else throw new Error(`Unknown or incomplete option: ${String(args[index])}`);
}
assert.ok(Number.isFinite(holdMilliseconds) && holdMilliseconds >= 50 && holdMilliseconds <= 2000);

if (!childMode) {
  await unlink(output).catch(
    /** @param {unknown} error */ (error) => {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "ENOENT"
      )
        throw error;
    },
  );
  const script = fileURLToPath(import.meta.url);
  const watchdogMilliseconds = holdMilliseconds + 5_000;
  const child = Bun.spawn(
    [
      process.execPath,
      script,
      "--child",
      "--addon",
      addonPath,
      "--out",
      output,
      "--hold-ms",
      String(holdMilliseconds),
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const stdoutPromise = new Response(child.stdout).text();
  const stderrPromise = new Response(child.stderr).text();
  const outcome = await Promise.race([
    child.exited.then((exitCode) => ({ kind: "exit", exitCode })),
    Bun.sleep(watchdogMilliseconds).then(() => ({ kind: "timeout" })),
  ]);
  if (!("exitCode" in outcome)) {
    child.kill("SIGKILL");
    await child.exited;
  }
  const stdout = await stdoutPromise;
  const stderr = await stderrPromise;
  /** @type {Record<string,unknown>} */
  let evidence;
  if (!("exitCode" in outcome)) {
    evidence = {
      schema: 2,
      classification: "native-synthetic",
      operation: "own-window performWindowDragWithEvent tracking",
      holdMilliseconds,
      childCompleted: false,
      externalWatchdog: { timeoutMilliseconds: watchdogMilliseconds, fired: true },
      trackingEntered: "unknown-child-stalled",
      performWindowDragCallEntered: "unknown-child-stalled",
      performWindowDragCallExited: "unknown-child-stalled",
      resizeObserved: "unknown-child-stalled",
      hardPumpBoundProven: false,
      conclusion: "The child stalled until the external watchdog killed it.",
      stderr,
    };
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`);
  } else {
    assert.equal(outcome.exitCode, 0, `Tracking child failed:\n${stderr}${stdout}`);
    evidence = z.record(z.string(), z.unknown()).parse(JSON.parse(await readFile(output, "utf8")));
    evidence.childCompleted = true;
    evidence.externalWatchdog = { timeoutMilliseconds: watchdogMilliseconds, fired: false };
    await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`);
  }
  console.log(JSON.stringify(evidence, null, 2));
  process.exit(0);
}

const addon = admitNativeHostAddon(createRequire(import.meta.url)(addonPath));
const host = addon.createWindow({
  title: "Yore AppKit tracking-loop probe",
  width: 480,
  height: 320,
});
/** @type {number[]} */
const startupPollDurations = [];
/** @type {number[]} */
const armedPollDurations = [];
/** @type {NativeHostViewport[]} */
const armedViewportValues = [];
/** @type {number[]} */
const heartbeatTimes = [];
/** @type {ReturnType<typeof setInterval>|undefined} */
let heartbeat;
try {
  const readyDeadline = performance.now() + 2_000;
  /** @type {NativeHostViewport|undefined} */
  let initialViewport;
  while (performance.now() < readyDeadline && !initialViewport) {
    const before = performance.now();
    const events = host.poll();
    startupPollDurations.push(performance.now() - before);
    initialViewport = events.find((event) => event.type === "viewport");
    await Bun.sleep(5);
  }
  assert.ok(initialViewport, "Native viewport did not become ready");
  const statusBefore = host.status();
  const armedAt = performance.now();
  heartbeatTimes.push(armedAt);
  heartbeat = setInterval(() => heartbeatTimes.push(performance.now()), 5);
  const armed = host.armSyntheticWindowDragTracking(holdMilliseconds);
  assert.equal(armed.classification, "native-synthetic");
  const probeDeadline = armedAt + holdMilliseconds + 1_000;
  while (performance.now() < probeDeadline) {
    const before = performance.now();
    const events = host.poll();
    armedPollDurations.push(performance.now() - before);
    for (const event of events) if (event.type === "viewport") armedViewportValues.push(event);
    await Bun.sleep(5);
  }
  const statusAfter = host.status();
  const gaps = heartbeatTimes.slice(1).map((time, index) => time - heartbeatTimes[index]);
  /** @param {readonly number[]} values */
  const max = (values) => (values.length === 0 ? 0 : Math.max(...values));
  const windowMoved =
    statusAfter.windowX !== statusBefore.windowX || statusAfter.windowY !== statusBefore.windowY;
  const resizeObserved = statusAfter.windowResizeCount > statusBefore.windowResizeCount;
  const performWindowDragCallEntered = statusAfter.syntheticPerformWindowDragCallEntered;
  const performWindowDragCallExited = statusAfter.syntheticPerformWindowDragCallExited;
  const trackingGeometryObserved = windowMoved || resizeObserved;
  const trackingEntered = performWindowDragCallEntered && trackingGeometryObserved;
  const evidence = {
    schema: 2,
    classification: "native-synthetic",
    operation: "own-window performWindowDragWithEvent tracking",
    holdMilliseconds,
    startup: {
      maxPollMilliseconds: max(startupPollDurations),
      pollCount: startupPollDurations.length,
      initialViewport,
    },
    armed: {
      maxPollMilliseconds: max(armedPollDurations),
      maxHeartbeatGapMilliseconds: max(gaps),
      heartbeatCount: heartbeatTimes.length,
      pollCount: armedPollDurations.length,
      elapsedMilliseconds: performance.now() - armedAt,
    },
    trackingEntered,
    performWindowDragCallEntered,
    performWindowDragCallExited,
    trackingGeometryObserved,
    resizeObserved,
    armedViewportValues,
    originBefore: { x: statusBefore.windowX, y: statusBefore.windowY },
    originAfter: { x: statusAfter.windowX, y: statusAfter.windowY },
    windowMoved,
    hardPumpBoundProven: false,
    trackingLoopBlockingReproduced:
      trackingEntered &&
      (max(armedPollDurations) >= holdMilliseconds * 0.75 || max(gaps) >= holdMilliseconds * 0.75),
    conclusion: trackingEntered
      ? "Synthetic tracking changed native geometry; timing remains native-synthetic rather than physical-input evidence."
      : performWindowDragCallEntered
        ? "The own-app event reached performWindowDragWithEvent, but AppKit changed no geometry; tracking acceptance and live drag/resize starvation remain unresolved."
        : "Injection did not reach performWindowDragWithEvent; the live physical drag/resize starvation risk remains unresolved.",
    caveat:
      "Synthetic own-process events do not prove physical input behavior; sendEvent duration is not bounded by the outer 2 ms pump budget.",
  };
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(evidence, null, 2)}\n`);
} finally {
  if (heartbeat) clearInterval(heartbeat);
  host.dispose();
  host.dispose();
}
