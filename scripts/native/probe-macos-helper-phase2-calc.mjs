#!/usr/bin/env bun
import assert from "node:assert/strict";
import { z } from "zod";
const recordSchema = z.record(z.string(), z.unknown());
/** @param {unknown} error */
function errorCode(error) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const childSchema = z.looseObject({
  classification: z.string(),
  cleanupComplete: z.boolean(),
  calculator: z.looseObject({ buttonCount: z.number(), fontRoles: z.array(z.string()) }),
  canvasKit: z.looseObject({ version: z.string() }),
  session: z.looseObject({
    acceptedFrames: z.number(),
    renderAttempts: z.number(),
    resizeActivations: z.number(),
    surfaceRejections: z.number(),
    retirements: z.number(),
    surfaceOffers: z.number(),
    heartbeat: z.number(),
    schedulerAdvanceCalls: z.number(),
    schedulerAdvancedMilliseconds: z.number(),
    dirtyInvalidations: z.number(),
    startupHeartbeatGapMilliseconds: z.number(),
    maximumSteadyHeartbeatGapMilliseconds: z.number(),
    idleWindowMilliseconds: z.number(),
    idleWindowCpuRatio: z.number(),
    idleWindowRenderGrowth: z.number(),
    idleWindowSubmitGrowth: z.number(),
    fixtureInvalidationsReceived: z.number(),
    allocationFailureInjected: z.boolean(),
    idleWindowComplete: z.boolean(),
    idleWindowSurfaceLiveThroughout: z.boolean(),
  }),
  memory: z.looseObject({
    currentCanvasKitBytes: z.number(),
    currentPendingSnapshotBytes: z.number(),
    peakCanvasKitBytes: z.number(),
    maximumCanvasKitBytes: z.number(),
  }),
});

const outputDirectory =
  process.env.YORE_NATIVE_CALC_OUTPUT ?? "/private/tmp/yore-native-helper-phase2-sdl";
const bundle =
  process.env.YORE_NATIVE_CALC_BUNDLE ??
  resolve(outputDirectory, "YoreNativeHelperPhase2SDL-calc.app");
const helper = resolve(bundle, "Contents/MacOS/YoreSDLHost");
const injectAllocationFailure = process.env.YORE_NATIVE_CALC_INJECT_ALLOC_FAIL === "1";
const suffix = injectAllocationFailure ? "calc-allocation-failure" : "calc";
const childEvidence = resolve(outputDirectory, `${suffix}-child.json`);
const capturePath = resolve(outputDirectory, `${suffix}-native-surface.bmp`);
const probeEvidence = resolve(outputDirectory, `probe-${suffix}.json`);
const lifetimeMilliseconds = 20_000;
const startedAt = performance.now();
await mkdir(outputDirectory, { recursive: true });

/** @param {number} pid */
function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (errorCode(error) === "ESRCH") return false;
    throw error;
  }
}

/** @param {ReadableStream<Uint8Array>} stream */
function collect(stream) {
  /** @type {string[]} */
  const lines = [];
  /** @type {ReadableStreamDefaultReader<Uint8Array> | undefined} */
  let reader;
  const completed = (async () => {
    reader = stream.getReader();
    const decoder = new TextDecoder();
    let remainder = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      remainder += decoder.decode(value, { stream: true });
      const parts = remainder.split("\n");
      remainder = parts.pop() ?? "";
      lines.push(...parts);
    }
    remainder += decoder.decode();
    if (remainder) lines.push(remainder);
  })();
  return { lines, completed, cancel: () => reader?.cancel() };
}

/** @param {readonly string[]} lines
 * @param {string} tag */
function tagged(lines, tag) {
  const line = lines.find(/** @param {string} value */ (value) => value.startsWith(`${tag} `));
  return line ? recordSchema.parse(JSON.parse(line.slice(tag.length + 1))) : null;
}

/** @template T
 * @param {T | PromiseLike<T>} promise
 * @param {string} stage */
async function bounded(promise, stage) {
  const remaining = Math.max(0, startedAt + lifetimeMilliseconds - performance.now());
  if (remaining === 0) throw new Error(`Calculator probe deadline at ${stage}`);
  const result = await Promise.race([
    Promise.resolve(promise).then((value) => ({ value })),
    Bun.sleep(remaining).then(() => ({ timeout: true })),
  ]);
  if ("timeout" in result) throw new Error(`Calculator probe deadline at ${stage}`);
  return result.value;
}

/** @template T
 * @param {()=>T | PromiseLike<T>} operation
 * @param {string} stage */
async function waitFor(operation, stage) {
  while (performance.now() < startedAt + lifetimeMilliseconds) {
    const value = await bounded(Promise.resolve().then(operation), stage);
    if (value) return value;
    await bounded(Bun.sleep(5), `${stage} wait`);
  }
  throw new Error(`Calculator probe deadline at ${stage}`);
}

/** @param {number} pid */
async function directChildren(pid) {
  const query = Bun.spawn(["/usr/bin/pgrep", "-P", String(pid)], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await bounded(
    Promise.all([
      query.exited,
      new Response(query.stdout).text(),
      new Response(query.stderr).text(),
    ]),
    "direct-child query",
  );
  if (exitCode === 1) return [];
  assert.equal(exitCode, 0, stderr);
  return stdout.trim().split(/\s+/).filter(Boolean).map(Number);
}

async function slotFiles() {
  return (await readdir("/private/tmp"))
    .filter(/** @param {string} name */ (name) => name.startsWith("yore-native-pixel-"))
    .sort();
}

const slotsBefore = await slotFiles();
const processHandle = Bun.spawn(
  [
    helper,
    "--phase2-calc",
    "--child-evidence",
    childEvidence,
    "--phase2-view-png",
    capturePath,
    "--deadline-ms",
    "15000",
  ],
  {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      ...(injectAllocationFailure ? { YORE_NATIVE_CALC_ALLOC_FAIL_GENERATION: "2" } : {}),
    },
  },
);
const helperPid = processHandle.pid;
const stdout = collect(processHandle.stdout);
const stderr = collect(processHandle.stderr);
/** @type {number | null} */
let childPid = null;
let cleaned = false;

async function cleanup() {
  if (cleaned) return;
  try {
    if (childPid && processAlive(childPid)) process.kill(childPid, 9);
  } catch (error) {
    if (errorCode(error) !== "ESRCH") throw error;
  }
  try {
    if (processAlive(helperPid)) processHandle.kill(9);
  } catch (error) {
    if (errorCode(error) !== "ESRCH") throw error;
  }
  await bounded(processHandle.exited, "cleanup helper exit").catch(() => {});
  await waitFor(
    () => !processAlive(helperPid) && (!childPid || !processAlive(childPid)),
    "cleanup process death",
  );
  await bounded(Promise.all([stdout.completed, stderr.completed]), "cleanup pipe EOF").catch(
    async () => {
      await bounded(Promise.all([stdout.cancel(), stderr.cancel()]), "cleanup pipe cancel");
    },
  );
  cleaned = true;
}

/** @type {unknown} */
let evidence;
try {
  const ready = await waitFor(() => tagged(stdout.lines, "PHASE2_READY"), "READY");
  assert.equal(ready.helperPid, helperPid);
  const reportedChildPid = z.number().int().min(2).parse(ready.childPid);
  const children = await waitFor(async () => {
    const values = await directChildren(helperPid);
    return values.includes(reportedChildPid) ? values : null;
  }, "validated direct child");
  assert.equal(children.length, 1);
  childPid = reportedChildPid;

  const exitCode = await bounded(processHandle.exited, "helper exit");
  await bounded(Promise.all([stdout.completed, stderr.completed]), "pipe EOF");
  await waitFor(
    () => !processAlive(helperPid) && !processAlive(reportedChildPid),
    "natural process death",
  );
  const result = tagged(stdout.lines, "PHASE2_RESULT");
  assert.ok(result, `Missing PHASE2_RESULT; stderr: ${stderr.lines.join("\n")}`);
  /** @type {unknown} */
  const rawChild = JSON.parse(await bounded(readFile(childEvidence, "utf8"), "child evidence"));
  const capture = await bounded(readFile(capturePath), "native surface capture");
  const slotsAfter = await slotFiles();
  await bounded(
    writeFile(
      resolve(outputDirectory, `${suffix}-handoff.json`),
      `${JSON.stringify(
        {
          schema: 1,
          exitCode,
          result,
          child: rawChild,
          stdout: stdout.lines,
          stderr: stderr.lines,
          slotsBefore,
          slotsAfter,
        },
        null,
        2,
      )}\n`,
    ),
    "failure-preserving handoff",
  );

  assert.equal(exitCode, 0);
  const child = childSchema.parse(rawChild);
  assert.equal(
    result.classification,
    injectAllocationFailure
      ? "graceful-bgra-resize-rejected-shutdown"
      : "graceful-bgra-session-shutdown",
  );
  assert.ok(z.number().parse(result.verifiedFrames) >= (injectAllocationFailure ? 1 : 3));
  assert.equal(result.checksumMismatches, 0);
  assert.equal(result.frameReleases, result.verifiedFrames);
  assert.ok(z.number().parse(result.surfaceOffers) >= 2);
  assert.equal(result.surfaceRejections, injectAllocationFailure ? 1 : 0);
  assert.equal(
    z.number().parse(result.surfaceRetirements) + z.number().parse(result.surfaceRejections),
    result.surfaceOffers,
  );
  assert.equal(
    result.verifiedFrames,
    z.number().parse(result.framesPresented) +
      z.number().parse(result.preparationFailures) +
      z.number().parse(result.supersededFrames) +
      z.number().parse(result.staleFrameDiscards),
  );
  assert.equal(
    result.sharedReadCompletions,
    z.number().parse(result.framesPresented) +
      z.number().parse(result.staleAfterCopyDiscards) +
      z.number().parse(result.stalePreparedDiscards) +
      z.number().parse(result.staleBeforeInstallDiscards),
  );
  assert.equal(
    z.number().parse(result.liveIdleWindowMilliseconds) >= 250,
    !injectAllocationFailure,
  );
  assert.equal(result.liveIdleCommitGrowth, 0);
  assert.equal(result.liveIdlePresentationGrowth, 0);
  assert.equal(result.fixtureInvalidationsSent, injectAllocationFailure ? 0 : 1);
  assert.equal(result.postIdlePresentations, injectAllocationFailure ? 0 : 1);
  assert.equal(result.adapterOwnedBytes, 0);
  assert.equal(result.capturedView, true);
  assert.equal(result.oldImageRetainedAfterOfferRejection, injectAllocationFailure);
  assert.equal(result.resizeCoordinationClearedAfterOfferRejection, injectAllocationFailure);
  if (injectAllocationFailure) {
    assert.equal(z.array(z.number()).parse(result.topLeftRgba).at(3), 255);
    assert.equal(z.array(z.number()).parse(result.bottomLeftRgba).at(3), 255);
  }
  assert.equal(result.imagesCleared, true);
  assert.ok(z.number().parse(result.bitmapWidth) > 0 && z.number().parse(result.bitmapHeight) > 0);
  assert.equal(result.lockRequiredCopyExercised, true);
  assert.equal(result.shutdownAck, true);
  assert.equal(result.cleanEof, true);

  assert.equal(child.classification, "graceful-calc-shutdown");
  assert.equal(child.calculator.buttonCount, 19);
  assert.deepEqual(child.calculator.fontRoles, ["ui", "mono", "display"]);
  assert.equal(child.canvasKit.version, "0.42.0");
  assert.equal(child.session.acceptedFrames, result.verifiedFrames);
  assert.equal(child.session.renderAttempts, child.session.acceptedFrames);
  assert.ok(child.session.resizeActivations >= (injectAllocationFailure ? 0 : 1));
  assert.equal(child.session.surfaceRejections, injectAllocationFailure ? 1 : 0);
  assert.equal(child.session.allocationFailureInjected, injectAllocationFailure);
  assert.equal(
    child.session.retirements + child.session.surfaceRejections,
    child.session.surfaceOffers,
  );
  assert.ok(child.session.heartbeat >= 5);
  assert.ok(child.session.schedulerAdvanceCalls >= 5);
  assert.ok(child.session.schedulerAdvancedMilliseconds >= (injectAllocationFailure ? 0 : 200));
  assert.ok(child.session.dirtyInvalidations >= 2);
  assert.ok(child.session.startupHeartbeatGapMilliseconds >= 0);
  assert.ok(child.session.maximumSteadyHeartbeatGapMilliseconds >= 0);
  if (!injectAllocationFailure) {
    assert.ok(child.session.idleWindowMilliseconds >= 200);
    assert.ok(child.session.idleWindowCpuRatio >= 0 && child.session.idleWindowCpuRatio < 0.6);
    assert.equal(child.session.idleWindowRenderGrowth, 0);
    assert.equal(child.session.idleWindowSubmitGrowth, 0);
    assert.equal(child.session.idleWindowComplete, true);
    assert.equal(child.session.idleWindowSurfaceLiveThroughout, true);
    assert.equal(child.session.fixtureInvalidationsReceived, 1);
  } else {
    assert.equal(child.session.idleWindowComplete, false);
    assert.equal(child.session.fixtureInvalidationsReceived, 0);
  }
  assert.equal(child.memory.currentCanvasKitBytes, 0);
  assert.equal(child.memory.currentPendingSnapshotBytes, 0);
  assert.ok(child.memory.peakCanvasKitBytes <= child.memory.maximumCanvasKitBytes);
  assert.equal(child.cleanupComplete, true);
  assert.deepEqual(slotsAfter, slotsBefore);

  evidence = {
    schema: 1,
    classification: injectAllocationFailure
      ? "partial-m1-native-calculator-resize-allocation-failure-pass"
      : "partial-m1-native-calculator-sdl-pass",
    injectedSecondGenerationAllocationFailure: injectAllocationFailure,
    launchMode: "direct-bundle-main-executable",
    watchdogMilliseconds: lifetimeMilliseconds,
    helperPid,
    childPid,
    exitCode,
    result,
    child,
    nativeSurfaceBitmap: {
      path: capturePath,
      bytes: capture.byteLength,
      sha256: createHash("sha256").update(capture).digest("hex"),
      classification: "SDL-window-surface-bitmap-not-window-server-screenshot",
    },
    cleanup: { slotsBefore, slotsAfter, helperGone: true, childGone: true },
    exclusions: [
      "Not the normal desktop bootstrap or registry launch path",
      "No physical input, live resize, IME, accessibility, or VoiceOver proof",
      "No window-server screenshot claim",
    ],
  };
  await writeFile(probeEvidence, `${JSON.stringify(evidence, null, 2)}\n`);
  cleaned = true;
} finally {
  await cleanup();
}

console.log(JSON.stringify(evidence, null, 2));
