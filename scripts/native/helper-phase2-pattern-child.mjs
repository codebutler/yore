#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { openPhase2PatternTransport } from "./helper-phase2-transport.mjs";
/** @import {NativeInputBatch} from "../../sdk/platform/native/native-desktop-value-adapter.ts" */
/** @typedef {{generation:bigint,geometryRevision:bigint,width:number,height:number,rowBytes:number,scale:number,retired:boolean,retry:{sequence:bigint,pixels:Uint8Array}|null}} Surface */
/** @param {unknown} error */
function nativeErrorCode(error) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/** @param {unknown} error */
function nativeErrorStack(error) {
  const stack =
    typeof error === "object" && error !== null && "stack" in error ? error.stack : undefined;
  return stack ?? error;
}

const options = { addon: "", evidence: "", terminalHoldMilliseconds: 0 };
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
  if (args[index] === "--addon" && args[index + 1]) options.addon = resolve(args[++index]);
  else if (args[index] === "--evidence" && args[index + 1])
    options.evidence = resolve(args[++index]);
  else if (args[index] === "--terminal-hold-ms" && args[index + 1])
    options.terminalHoldMilliseconds = Number(args[++index]);
  else throw new Error(`Unknown or incomplete option: ${String(args[index])}`);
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
const commitFault = process.env.YORE_NATIVE_PATTERN_COMMIT_FAULT ?? "";
const nativeInputFixture = process.env.YORE_NATIVE_HELPER_PHASE2_INPUT === "1";
assert.ok(
  commitFault === "" ||
    commitFault === "result-allocation-once" ||
    commitFault === "response-property-once",
  "Unknown private commit fault mode",
);
/** @type {Map<bigint, Surface>} */
const surfaces = new Map();
/** @type {Array<{generation:string,sequence:string,checksum:string}>} */
const checksums = [];
/** @type {ReturnType<typeof openPhase2PatternTransport> | undefined | null} */
let transport;
function disposeTransport() {
  transport?.dispose();
}
function activeTransport() {
  if (!transport) throw new Error("Pattern transport is not open");
  return transport;
}
let heartbeat = 0n;
let helloReceived = false;
let helloAckSent = false;
let backpressureAttempts = 0;
let retryAccepted = 0;
let retryCanceledOnRetire = 0;
let acceptedFrames = 0;
let releases = 0;
let retireRequests = 0;
let retirements = 0;
let peakMappedBytes = 0n;
let peakMappedGenerations = 0;
let commitFaultObserved = false;
let postFaultDisposed = false;
/** @type {unknown} */
let commitFaultCode = null;
let validationRejects = 0;
let nonzeroByteOffsetFrames = 0;
let maximumCopyNanoseconds = 0n;
let latestObservedRevision = 0n;
let activationRetryAt = 0;
let setupFailureObserved = false;
let inputActivationCount = 0;
let inputResyncCount = 0;
let inputLiveCount = 0;
let inputBatchCount = 0;
let pointerObservations = 0;
let wheelObservations = 0;
let keyObservations = 0;
let focusObservations = 0;
let captureObservations = 0;
let captureConfirmed = 0;
let captureRefused = 0;
let captureReleased = 0;
let captureLost = 0;
let lossObservations = 0;
let separatedPhysicalAndLayoutKey = false;
let lateRetiringActivationRejected = false;
let supersededActivationRejected = false;
let staleResyncRejected = 0;
/** @type {Set<bigint>} */
const activatedRevisions = new Set();

/** @param {string} classification
 * @param {Record<string,unknown>} [extra] */
async function writeEvidence(classification, extra = {}) {
  /** @type {ReturnType<ReturnType<typeof openPhase2PatternTransport>["status"]> | null} */
  let rawStatus = null;
  if (transport && classification !== "parent-eof" && classification !== "commit-response-fault") {
    try {
      rawStatus = activeTransport().status();
    } catch {}
  }
  const status = rawStatus ? { ...rawStatus, mappedBytes: rawStatus.mappedBytes.toString() } : null;
  const evidence = {
    schema: 1,
    classification,
    pid: process.pid,
    parentPid: process.ppid,
    elapsedMilliseconds: Math.round(performance.now() - startedAt),
    helloReceived,
    helloAckSent,
    heartbeat: Number(heartbeat),
    surfaceOffers: surfaces.size,
    acceptedFrames,
    backpressureAttempts,
    retryAccepted,
    retryCanceledOnRetire,
    releases,
    retireRequests,
    retirements,
    peakMappedBytes: peakMappedBytes.toString(),
    peakMappedGenerations,
    commitFault,
    commitFaultObserved,
    commitFaultCode,
    postFaultDisposed,
    validationRejects,
    nonzeroByteOffsetFrames,
    maximumCopyNanoseconds: maximumCopyNanoseconds.toString(),
    nativeInputFixture,
    input: {
      latestObservedRevision: latestObservedRevision.toString(),
      setupFailureObserved,
      inputActivationCount,
      inputResyncCount,
      inputLiveCount,
      inputBatchCount,
      pointerObservations,
      wheelObservations,
      keyObservations,
      focusObservations,
      captureObservations,
      captureConfirmed,
      captureRefused,
      captureReleased,
      captureLost,
      lossObservations,
      separatedPhysicalAndLayoutKey,
      lateRetiringActivationRejected,
      supersededActivationRejected,
      staleResyncRejected,
    },
    finalStatus: status,
    checksums,
    ...extra,
  };
  await mkdir(dirname(options.evidence), { recursive: true });
  const temporary = `${options.evidence}.tmp-${String(process.pid)}`;
  await writeFile(temporary, `${JSON.stringify(evidence, null, 2)}\n`);
  await rename(temporary, options.evidence);
}

/** @param {Surface} surface
 * @param {bigint} sequence */
function makePatternFrame(surface, sequence) {
  const byteLength = surface.rowBytes * surface.height;
  assert.ok(Number.isSafeInteger(byteLength) && byteLength > 0, "checked pattern byte length");
  const backing = new ArrayBuffer(byteLength + 32);
  const pixels = new Uint8Array(backing, 16, byteLength);
  const generationByte = Number(surface.generation & 0xffn);
  const sequenceByte = Number(sequence & 0xffn);
  for (let y = 0; y < surface.height; y++) {
    const rowOffset = y * surface.rowBytes;
    for (let x = 0; x < surface.width; x++) {
      const pixelOffset = rowOffset + x * 4;
      for (let channel = 0; channel < 3; channel++) {
        pixels[pixelOffset + channel] =
          (generationByte * 17 + sequenceByte * 29 + y * 7 + x * 11 + channel * 53) & 0xff;
      }
      pixels[pixelOffset + 3] = 0xff;
    }
  }
  return pixels;
}

/** @param {Surface} surface
 * @param {bigint} sequence
 * @param {Uint8Array} pixels */
function commitFrame(surface, sequence, pixels) {
  assert.equal(pixels.byteOffset, 16, "fixture exercises a nonzero Uint8Array byte offset");
  const committed = activeTransport().commitBgraFrame(
    surface.generation,
    sequence,
    pixels,
    surface.width,
    surface.height,
    surface.rowBytes,
  );
  if (committed.accepted) {
    nonzeroByteOffsetFrames++;
    maximumCopyNanoseconds =
      committed.copyNanoseconds > maximumCopyNanoseconds
        ? committed.copyNanoseconds
        : maximumCopyNanoseconds;
  }
  return committed;
}

/** @param {Surface} surface */
function verifyCommitArguments(surface) {
  const exactLength = surface.rowBytes * surface.height;
  /** @param {()=>unknown} operation */
  const reject = (operation) => {
    assert.throws(
      operation,
      (error) => nativeErrorCode(error) === "ERR_NATIVE_PATTERN_ARGUMENT",
      "invalid BGRA storage or layout must be rejected",
    );
    validationRejects++;
    const status = activeTransport().status();
    assert.equal(status.pendingCommits, 0);
    assert.equal(status.queuedFrames, 0);
  };
  reject(() =>
    activeTransport().commitBgraFrame(
      surface.generation,
      1n,
      new Int8Array(exactLength),
      surface.width,
      surface.height,
      surface.rowBytes,
    ),
  );
  reject(() =>
    activeTransport().commitBgraFrame(
      surface.generation,
      1n,
      new Uint8Array(0),
      surface.width,
      surface.height,
      surface.rowBytes,
    ),
  );
  reject(() =>
    activeTransport().commitBgraFrame(
      surface.generation,
      1n,
      new Uint8Array(new SharedArrayBuffer(exactLength)),
      surface.width,
      surface.height,
      surface.rowBytes,
    ),
  );
  reject(() =>
    activeTransport().commitBgraFrame(
      surface.generation,
      1n,
      new Uint8Array(exactLength - 1),
      surface.width,
      surface.height,
      surface.rowBytes,
    ),
  );
  const detachedBacking = new ArrayBuffer(exactLength);
  const detached = new Uint8Array(detachedBacking);
  structuredClone(detachedBacking, { transfer: [detachedBacking] });
  assert.equal(detached.byteLength, 0);
  reject(() =>
    activeTransport().commitBgraFrame(
      surface.generation,
      1n,
      detached,
      surface.width,
      surface.height,
      surface.rowBytes,
    ),
  );
  reject(() =>
    activeTransport().commitBgraFrame(
      surface.generation,
      1n,
      new Uint8Array(exactLength),
      surface.width + 0.5,
      surface.height,
      surface.rowBytes,
    ),
  );
}

/** @param {bigint} generation */
function submitInitialFrames(generation) {
  const surface = surfaces.get(generation);
  assert.ok(surface);
  for (let sequence = 1n; sequence <= 3n; sequence++) {
    const pixels = makePatternFrame(surface, sequence);
    let committed;
    try {
      committed = commitFrame(surface, sequence, pixels);
    } catch (error) {
      if (commitFault === "result-allocation-once" && !commitFaultObserved && sequence === 1n) {
        commitFaultObserved = true;
        commitFaultCode = nativeErrorCode(error) ?? null;
        assert.equal(commitFaultCode, "ERR_NATIVE_PATTERN_INJECTED_RESULT");
        const status = activeTransport().status();
        assert.equal(status.pendingCommits, 0);
        assert.equal(status.queuedFrames, 0);
        committed = commitFrame(surface, sequence, pixels);
      } else if (
        commitFault === "response-property-once" &&
        !commitFaultObserved &&
        sequence === 1n
      ) {
        commitFaultObserved = true;
        commitFaultCode = nativeErrorCode(error) ?? null;
        assert.equal(commitFaultCode, "ERR_NATIVE_PATTERN_INJECTED_RESPONSE");
        assert.throws(
          () => activeTransport().status(),
          (disposed) => nativeErrorCode(disposed) === "ERR_NATIVE_PATTERN_DISPOSED",
        );
        postFaultDisposed = true;
        return false;
      } else {
        throw error;
      }
    }
    assert.ok(committed.accepted);
    checksums.push({
      generation: generation.toString(),
      sequence: sequence.toString(),
      checksum: committed.checksum.toString(),
    });
    acceptedFrames++;
  }
  const retryPixels = makePatternFrame(surface, 4n);
  const blocked = commitFrame(surface, 4n, retryPixels);
  assert.deepEqual(blocked, { accepted: false, reason: "backpressured" });
  backpressureAttempts++;
  surface.retry = { sequence: 4n, pixels: retryPixels };
  return true;
}

/** @param {Surface} surface */
function retryFrame(surface) {
  if (!surface.retry) return;
  const committed = commitFrame(surface, surface.retry.sequence, surface.retry.pixels);
  if (!committed.accepted) return;
  checksums.push({
    generation: surface.generation.toString(),
    sequence: "4",
    checksum: committed.checksum.toString(),
  });
  acceptedFrames++;
  retryAccepted++;
  surface.retry = null;
}

/** @param {bigint} revision
 * @param {bigint} generation */
function expectInputActivationRejected(revision, generation) {
  assert.throws(
    () => activeTransport().activateInputGeometry(revision, generation),
    (error) => nativeErrorCode(error) === "ERR_NATIVE_INPUT_ARGUMENT",
  );
}

function tryActivateLatestGeometry() {
  if (!nativeInputFixture || latestObservedRevision === 0n) return;
  const surface = [...surfaces.values()].at(-1);
  if (
    !surface ||
    surface.retired ||
    surface.geometryRevision !== latestObservedRevision ||
    activatedRevisions.has(latestObservedRevision)
  )
    return;
  if (!setupFailureObserved) {
    try {
      throw new Error("injected-subscriber-setup-failure");
    } catch (error) {
      assert.match(String(error), /injected-subscriber-setup-failure/);
      const status = activeTransport().status();
      assert.equal(status.inputLive, false);
      assert.equal(status.inputRecovering, true);
      setupFailureObserved = true;
      activationRetryAt = performance.now() + 20;
      return;
    }
  }
  if (performance.now() < activationRetryAt) return;
  const result = activeTransport().activateInputGeometry(
    latestObservedRevision,
    surface.generation,
  );
  if (!result.accepted) {
    assert.equal(result.reason, "backpressured");
    return;
  }
  activatedRevisions.add(latestObservedRevision);
  inputActivationCount++;
}

/** @param {NativeInputBatch} event */
function handleNativeInputBatch(event) {
  inputBatchCount++;
  const observations = event.observations;
  assert.ok(Array.isArray(event.observations));
  /** @type {Extract<NativeInputBatch["observations"][number], {kind:9}>[]} */
  const resyncSnapshots = [];
  for (const observation of observations) {
    if (observation.kind === 1) {
      latestObservedRevision = observation.revision;
    } else if (observation.kind === 2) {
      assert.ok(activatedRevisions.has(observation.revision));
    } else if (observation.kind === 3) {
      pointerObservations++;
      if (observation.capture === 2) captureConfirmed++;
      else if (observation.capture === 3) captureRefused++;
      else if (observation.capture === 4) captureReleased++;
      else if (observation.capture === 5) captureLost++;
    } else if (observation.kind === 4) {
      wheelObservations++;
    } else if (observation.kind === 5) {
      keyObservations++;
      if (observation.scancode !== observation.keycode) separatedPhysicalAndLayoutKey = true;
    } else if (observation.kind === 6) {
      focusObservations++;
    } else if (observation.kind === 7) {
      captureObservations++;
      if (observation.capture === 2) captureConfirmed++;
      else if (observation.capture === 3) captureRefused++;
      else if (observation.capture === 4) captureReleased++;
      else if (observation.capture === 5) captureLost++;
    } else if (observation.kind === 8) {
      lossObservations++;
    } else if (observation.kind === 9) {
      resyncSnapshots.push(observation);
    } else {
      inputLiveCount++;
    }
  }
  for (const snapshot of resyncSnapshots) {
    if (snapshot.revision !== latestObservedRevision) {
      assert.throws(
        () => activeTransport().acknowledgeInputResync(snapshot.token),
        (error) => nativeErrorCode(error) === "ERR_NATIVE_INPUT_ARGUMENT",
      );
      staleResyncRejected++;
      continue;
    }
    const acknowledged = activeTransport().acknowledgeInputResync(snapshot.token);
    assert.equal(acknowledged.accepted, true);
    inputResyncCount++;
  }
}

try {
  const require = createRequire(import.meta.url);
  transport = openPhase2PatternTransport(require(options.addon));
  if (nativeInputFixture) activeTransport().enableNativeInputObservations();
  const deadline = startedAt + 8000;
  let nextHeartbeatAt = Number.POSITIVE_INFINITY;
  let done = false;
  while (!done && performance.now() < deadline) {
    const events = activeTransport().poll();
    for (const event of events) {
      if (event.type === "hello") {
        assert.equal(helloReceived, false);
        helloReceived = true;
        activeTransport().sendHelloAck();
        helloAckSent = true;
        nextHeartbeatAt = performance.now();
        await writeEvidence("handshake");
      } else if (event.type === "surface-offer") {
        assert.equal(surfaces.has(event.generation), false);
        const accepted = activeTransport().acceptSurface(event.generation);
        assert.equal(accepted.accepted, true);
        surfaces.set(event.generation, {
          generation: event.generation,
          retry: null,
          retired: false,
          width: event.width,
          height: event.height,
          rowBytes: event.rowBytes,
          scale: event.scale,
          geometryRevision: event.geometryRevision,
        });
        if (nativeInputFixture && surfaces.size === 2) {
          const previous = [...surfaces.values()][0];
          expectInputActivationRejected(previous.geometryRevision, previous.generation);
          supersededActivationRejected = true;
        }
        const status = activeTransport().status();
        peakMappedBytes =
          status.mappedBytes > peakMappedBytes ? status.mappedBytes : peakMappedBytes;
        peakMappedGenerations = Math.max(peakMappedGenerations, status.mappedGenerations);
        if (commitFault === "" && surfaces.size === 1) {
          const offered = surfaces.get(event.generation);
          assert.ok(offered, "Offered pattern surface is absent");
          verifyCommitArguments(offered);
        }
        if (!submitInitialFrames(event.generation)) {
          await writeEvidence("commit-response-fault", {
            cleanupMode: "transport-poisoned-after-accepted-publication",
          });
          if (options.terminalHoldMilliseconds > 0)
            await Bun.sleep(options.terminalHoldMilliseconds);
          done = true;
          break;
        }
      } else if (event.type === "frame-release") {
        releases++;
        const surface = surfaces.get(event.generation);
        assert.ok(surface);
        retryFrame(surface);
      } else if (event.type === "retire-request") {
        retireRequests++;
        const surface = surfaces.get(event.generation);
        assert.ok(surface);
        if (surface.retry) {
          surface.retry = null;
          retryCanceledOnRetire++;
        }
        if (nativeInputFixture) {
          expectInputActivationRejected(surface.geometryRevision, surface.generation);
          lateRetiringActivationRejected = true;
        }
      } else if (event.type === "surface-retire") {
        retirements++;
        const surface = surfaces.get(event.generation);
        assert.ok(surface);
        surface.retired = true;
      } else if (event.type === "surface-rejected") {
        throw new Error(`Surface ${String(event.generation)} rejected: ${event.reason}`);
      } else if (event.type === "shutdown-request") {
        const status = activeTransport().status();
        assert.equal(status.mappedGenerations, 0);
        assert.equal(status.mappedBytes, 0n);
        assert.ok(surfaces.size >= 2);
        assert.equal(acceptedFrames, releases);
        assert.equal(backpressureAttempts, surfaces.size);
        assert.equal(retryAccepted + retryCanceledOnRetire, backpressureAttempts);
        assert.equal(retireRequests, surfaces.size);
        assert.equal(retirements, surfaces.size);
        assert.ok([...surfaces.values()].every((surface) => surface.retired));
        if (nativeInputFixture) {
          assert.equal(setupFailureObserved, true);
          assert.ok(inputActivationCount >= 1);
          assert.ok(inputResyncCount >= 1);
          assert.ok(inputLiveCount >= 1);
          assert.ok(pointerObservations >= 5);
          assert.ok(wheelObservations >= 1);
          assert.ok(keyObservations >= 2);
          assert.ok(focusObservations >= 2);
          assert.ok(lossObservations >= 1);
          assert.equal(separatedPhysicalAndLayoutKey, true);
          assert.equal(lateRetiringActivationRejected, true);
          assert.equal(supersededActivationRejected, true);
          assert.ok(captureConfirmed + captureRefused >= 1);
          assert.ok(captureRefused >= 1 || captureReleased + captureLost >= 1);
        }
        activeTransport().sendShutdownAck(heartbeat);
        await writeEvidence("graceful-pattern-shutdown", {
          shutdownReason: event.reason,
          cleanupMode:
            options.terminalHoldMilliseconds > 0
              ? "explicit-dispose-before-terminal-hold"
              : "napi-env-cleanup",
        });
        if (options.terminalHoldMilliseconds > 0) {
          activeTransport().dispose();
          await Bun.sleep(options.terminalHoldMilliseconds);
        }
        done = true;
      } else if (event.type === "eof") {
        await writeEvidence("parent-eof", { cleanupMode: "explicit-dispose-after-eof" });
        activeTransport().dispose();
        done = true;
      } else if (event.type === "native-input-batch" && nativeInputFixture) {
        handleNativeInputBatch(event);
      } else {
        throw new Error(`Unexpected pattern event ${event.type}`);
      }
    }
    tryActivateLatestGeometry();
    if (!done && helloAckSent && performance.now() >= nextHeartbeatAt) {
      heartbeat++;
      activeTransport().sendHeartbeat(heartbeat, BigInt(Math.round(performance.now() * 1_000_000)));
      nextHeartbeatAt += 20;
    }
    if (!done) await Bun.sleep(2);
  }
  if (!done) throw new Error("Phase-2 pattern child deadline expired");
} catch (error) {
  let terminalWaitError = null;
  if (nativeErrorCode(error) === "ERR_NATIVE_PATTERN_WRITE_CLOSED" && transport) {
    const eofDeadline = performance.now() + 1000;
    try {
      while (performance.now() < eofDeadline) {
        const events = activeTransport().poll();
        if (events.some((event) => event.type === "eof")) {
          await writeEvidence("parent-eof", {
            cleanupMode: "explicit-dispose-after-write-close-then-read-eof",
          });
          activeTransport().dispose();
          transport = null;
          break;
        }
        await Bun.sleep(2);
      }
    } catch (pollError) {
      terminalWaitError = String(nativeErrorStack(pollError));
    }
  }
  if (!transport) {
    // Read-side EOF, not the earlier write failure, established termination.
  } else {
    try {
      await writeEvidence("child-error", {
        errorCode: nativeErrorCode(error) ?? null,
        errorMessage: String(nativeErrorStack(error)),
        terminalWaitError,
      });
    } catch {}
    try {
      disposeTransport();
    } catch {}
    throw error;
  }
}
