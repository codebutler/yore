#!/usr/bin/env bun
import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const backend = process.env.YORE_NATIVE_PATTERN_BACKEND ?? "appkit";
assert.ok(["appkit", "sdl"].includes(backend));
const outputDirectory =
  process.env.YORE_NATIVE_PATTERN_OUTPUT ?? "/private/tmp/yore-native-helper-phase2-pattern";
const bundle = resolve(
  outputDirectory,
  backend === "sdl" ? "YoreNativeHelperPhase2SDL.app" : "YoreNativeHelperPhase2Pattern.app",
);
const helper =
  process.env.YORE_NATIVE_PATTERN_HELPER ??
  resolve(bundle, "Contents/MacOS", backend === "sdl" ? "YoreSDLHost" : "YoreAppKitHost");
const expectedFailureExit = backend === "sdl" ? 1 : 2;
const lifetimeMilliseconds = 10_000;
const stageMilliseconds = 8_500;
const activeScenarios = new Set();

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

function collect(stream) {
  const lines = [];
  let reader;
  const completed = (async () => {
    reader = stream.getReader();
    const decoder = new TextDecoder();
    let remainder = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      remainder += decoder.decode(value, { stream: true });
      const parts = remainder.split("\n");
      remainder = parts.pop();
      lines.push(...parts);
    }
    remainder += decoder.decode();
    if (remainder) lines.push(remainder);
  })();
  return { lines, completed, cancel: () => reader?.cancel() };
}

function parseTagged(lines, tag) {
  const line = lines.find((value) => value.startsWith(`${tag} `));
  return line ? JSON.parse(line.slice(tag.length + 1)) : null;
}

function exactTruncatedFrameStack(value) {
  if (typeof value !== "string") return false;
  const lines = value.split("\n");
  return (
    lines[0] === "Error: truncated-frame" &&
    lines.slice(1).every((line) => /^    at [^\n]+$/.test(line))
  );
}

function classifyHelperCrashEvidence(value, childPid) {
  if (!value || value.pid !== childPid) return null;
  if (value.classification === "parent-eof") return "clean-eof";
  if (
    value.classification === "child-error" &&
    value.errorCode === "ERR_NATIVE_PATTERN_WRITE_CLOSED" &&
    exactTruncatedFrameStack(value.terminalWaitError)
  )
    return "truncated-inflight-frame";
  return null;
}

const helperCrashClassifierAssertions = 6;
const sanitizedTruncatedEvidence = Object.freeze({
  pid: 4242,
  classification: "child-error",
  errorCode: "ERR_NATIVE_PATTERN_WRITE_CLOSED",
  terminalWaitError: "Error: truncated-frame\n    at poll (unknown)\n    at fixture.mjs:1:1",
});
assert.equal(
  classifyHelperCrashEvidence(sanitizedTruncatedEvidence, 4242),
  "truncated-inflight-frame",
);
assert.equal(
  classifyHelperCrashEvidence({ pid: 4242, classification: "parent-eof" }, 4242),
  "clean-eof",
);
assert.equal(classifyHelperCrashEvidence(sanitizedTruncatedEvidence, 4243), null);
assert.equal(
  classifyHelperCrashEvidence(
    { ...sanitizedTruncatedEvidence, errorCode: "ERR_NATIVE_PATTERN_PROTOCOL" },
    4242,
  ),
  null,
);
assert.equal(
  classifyHelperCrashEvidence(
    {
      ...sanitizedTruncatedEvidence,
      terminalWaitError: "Error: truncated-frame\nError: unrelated failure",
    },
    4242,
  ),
  null,
);
assert.equal(classifyHelperCrashEvidence({ pid: 4242, classification: "handshake" }, 4242), null);

async function bounded(scenario, promise, stage, cleanup = false) {
  const deadline = cleanup ? scenario.lifetimeDeadline : scenario.stageDeadline;
  const remaining = Math.max(0, deadline - performance.now());
  if (remaining === 0) throw new Error(`${scenario.name}: deadline at ${stage}`);
  const result = await Promise.race([
    Promise.resolve(promise).then((value) => ({ value })),
    Bun.sleep(remaining).then(() => ({ timeout: true })),
  ]);
  if (result.timeout) throw new Error(`${scenario.name}: deadline at ${stage}`);
  return result.value;
}

async function waitFor(scenario, predicate, stage, cleanup = false) {
  const deadline = cleanup ? scenario.lifetimeDeadline : scenario.stageDeadline;
  while (performance.now() < deadline) {
    const value = await bounded(
      scenario,
      Promise.resolve().then(predicate),
      `${stage} predicate`,
      cleanup,
    );
    if (value) return value;
    await bounded(scenario, Bun.sleep(5), `${stage} wait`, cleanup);
  }
  throw new Error(`${scenario.name}: deadline at ${stage}`);
}

async function directChildren(scenario, helperPid, cleanup = false) {
  const query = Bun.spawn(["/usr/bin/pgrep", "-P", String(helperPid)], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = new Response(query.stdout).text();
  const stderr = new Response(query.stderr).text();
  const exitCode = await bounded(scenario, query.exited, "pgrep exit", cleanup);
  const [text, error] = await bounded(
    scenario,
    Promise.all([stdout, stderr]),
    "pgrep pipe EOF",
    cleanup,
  );
  if (exitCode === 1) return [];
  assert.equal(exitCode, 0, error);
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(Number)
    .filter((pid) => Number.isSafeInteger(pid) && pid > 1);
}

async function launch(name, extraArguments = [], environment = {}) {
  const evidence = resolve(outputDirectory, `${name}-child.json`);
  const processHandle = Bun.spawn(
    [
      helper,
      "--phase2-pattern",
      "--child-evidence",
      evidence,
      "--deadline-ms",
      "8000",
      ...extraArguments,
    ],
    {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, ...environment },
    },
  );
  const startedAt = performance.now();
  const scenario = {
    name,
    evidence,
    processHandle,
    helperPid: processHandle.pid,
    childPid: null,
    stdout: collect(processHandle.stdout),
    stderr: collect(processHandle.stderr),
    exitPromise: processHandle.exited,
    stageDeadline: startedAt + stageMilliseconds,
    lifetimeDeadline: startedAt + lifetimeMilliseconds,
    cleaned: false,
  };
  activeScenarios.add(scenario);
  const ready = await waitFor(
    scenario,
    () => parseTagged(scenario.stdout.lines, "PHASE2_READY"),
    "READY",
  );
  assert.equal(ready.helperPid, scenario.helperPid);
  const children = await waitFor(
    scenario,
    async () => {
      const values = await directChildren(scenario, scenario.helperPid);
      return values.includes(ready.childPid) ? values : null;
    },
    "direct child",
  );
  assert.equal(children.length, 1);
  scenario.childPid = ready.childPid;
  return scenario;
}

async function observeGone(scenario, pids, cleanup = false) {
  await waitFor(scenario, () => pids.every((pid) => !processAlive(pid)), "process death", cleanup);
}

async function cleanup(scenario) {
  if (!scenario || scenario.cleaned) return;
  try {
    if (scenario.childPid && processAlive(scenario.childPid)) process.kill(scenario.childPid, 9);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
  try {
    if (processAlive(scenario.helperPid)) scenario.processHandle.kill(9);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
  await bounded(scenario, scenario.exitPromise, "cleanup helper exit", true).catch(() => {});
  await observeGone(scenario, [scenario.helperPid, scenario.childPid].filter(Boolean), true);
  await bounded(
    scenario,
    Promise.all([scenario.stdout.completed, scenario.stderr.completed]),
    "cleanup pipe EOF",
    true,
  ).catch(async () => {
    await bounded(
      scenario,
      Promise.all([scenario.stdout.cancel(), scenario.stderr.cancel()]),
      "cleanup reader cancel",
      true,
    );
  });
  scenario.cleaned = true;
  activeScenarios.delete(scenario);
}

async function finish(scenario) {
  let exitCode;
  try {
    exitCode = await bounded(scenario, scenario.exitPromise, "helper exit");
  } catch (error) {
    let childEvidence = null;
    try {
      childEvidence = JSON.parse(await readFile(scenario.evidence, "utf8"));
    } catch {}
    await writeFile(
      resolve(outputDirectory, `${scenario.name}-handoff.json`),
      `${JSON.stringify(
        {
          schema: 1,
          name: scenario.name,
          incomplete: true,
          error: String(error?.stack ?? error),
          helperAlive: processAlive(scenario.helperPid),
          childAlive: scenario.childPid ? processAlive(scenario.childPid) : null,
          childEvidence,
          stdout: scenario.stdout.lines,
          stderr: scenario.stderr.lines,
        },
        null,
        2,
      )}\n`,
    );
    throw error;
  }
  await bounded(
    scenario,
    Promise.all([scenario.stdout.completed, scenario.stderr.completed]),
    "natural pipe EOF",
  );
  await observeGone(scenario, [scenario.helperPid, scenario.childPid]);
  const result = parseTagged(scenario.stdout.lines, "PHASE2_RESULT");
  const child = JSON.parse(
    await bounded(scenario, readFile(scenario.evidence, "utf8"), "evidence"),
  );
  const finished = {
    exitCode,
    result,
    child,
    stdout: scenario.stdout.lines,
    stderr: scenario.stderr.lines,
  };
  await persistHandoff(scenario.name, finished);
  return finished;
}

async function persistHandoff(name, finished) {
  await writeFile(
    resolve(outputDirectory, `${name}-handoff.json`),
    `${JSON.stringify(
      {
        schema: 1,
        name,
        exitCode: finished.exitCode,
        helperResult: finished.result,
        childEvidence: finished.child,
        helperCrashTermination: finished.helperCrashTermination,
        stdout: finished.stdout,
        stderr: finished.stderr,
      },
      null,
      2,
    )}\n`,
  );
}

async function slotFiles() {
  return (await readdir("/private/tmp")).filter((name) => name.startsWith("yore-native-pixel-"));
}

const slotsBefore = await slotFiles();
const results = {
  normal: [],
  resultAllocationFault: null,
  responsePropertyFault: null,
  terminalHold: null,
  childCrash: null,
  helperCrash: null,
  updateFailure: null,
  surfaceQueryFailure: null,
  earlyClosePendingPrepare: null,
  earlyQuitPendingInstall: null,
  nativeInputFixture: null,
  geometrySupersession: {},
  resizeRequestSupersession: null,
};
try {
  if (backend === "sdl") {
    const scenario = await launch("resize-request-supersession", [
      "--phase2-supersede-first-resize-request",
    ]);
    try {
      const finished = await finish(scenario);
      assert.equal(finished.exitCode, 0);
      assert.equal(finished.result.classification, "graceful-pattern-shutdown");
      assert.ok(
        finished.result.resizeRequestAttempts >= 2 && finished.result.resizeRequestAttempts <= 3,
      );
      assert.ok(
        finished.result.resizeRequestsSuperseded >= 1 &&
          finished.result.resizeRequestsSuperseded < finished.result.resizeRequestAttempts,
      );
      assert.equal(finished.result.resizeCommandAccepted, true);
      assert.equal(finished.result.resizeGeometryObserved, true);
      assert.equal(finished.result.resizedLogicalWidth, 400);
      assert.equal(finished.result.geometryConsistencyCorrections, 0);
      assert.ok(finished.result.geometryChanges >= 3 && finished.result.geometryChanges <= 5);
      assert.equal(finished.result.surfaceRetirements, finished.result.surfaceOffers);
      assert.equal(finished.child.finalStatus.mappedGenerations, 0);
      results.resizeRequestSupersession = finished;
    } finally {
      await cleanup(scenario);
    }
  }

  if (backend === "sdl") {
    const scenario = await launch("differing-size-supersession", [
      "--phase2-inject-differing-resize-supersession",
    ]);
    try {
      const finished = await finish(scenario);
      assert.equal(finished.exitCode, 0);
      assert.equal(finished.result.classification, "graceful-pattern-shutdown");
      assert.equal(finished.result.resizeRequestAttempts, 1);
      assert.equal(finished.result.resizeRequestsSuperseded, 0);
      assert.equal(finished.result.differingGeometryFixtureChanges, 2);
      assert.equal(finished.result.geometryConsistencyCorrections, 0);
      assert.equal(finished.result.initialLogicalWidth, 320);
      assert.equal(finished.result.resizedLogicalWidth, 464);
      assert.notEqual(finished.result.resizedLogicalWidth, 400);
      assert.ok(finished.result.staleBeforeInstallDiscards >= 1);
      assert.ok(finished.result.staleBeforeCopyDiscards >= 1);
      assert.ok(finished.result.surfaceOffers >= 4);
      assert.equal(finished.result.surfaceRetirements, finished.result.surfaceOffers);
      assert.ok(finished.result.peakMappedBytes <= 96 * 1024 * 1024);
      assert.equal(finished.result.frameReleases, finished.result.verifiedFrames);
      assert.equal(finished.child.finalStatus.mappedGenerations, 0);
      assert.equal(finished.child.finalStatus.mappedBytes, "0");
      assert.ok(
        finished.stderr.some((line) =>
          line.includes("source=differing-fixture-before-install logical=448.000x272.000"),
        ),
      );
      assert.ok(
        finished.stderr.some((line) =>
          line.includes("source=differing-fixture-repeated-change logical=464.000x280.000"),
        ),
      );
      results.geometrySupersession["differing-size"] = finished;
    } finally {
      await cleanup(scenario);
    }
  }

  if (backend === "sdl") {
    const scenario = await launch("native-input-fixture", ["--phase2-native-input-fixture"]);
    try {
      const finished = await finish(scenario);
      assert.equal(finished.exitCode, 0);
      assert.equal(finished.result.classification, "graceful-pattern-shutdown");
      assert.equal(finished.result.nativeInputFixtureInjected, true);
      assert.equal(finished.result.resizeCommandQueued, true);
      assert.equal(finished.result.resizeCommandAccepted, true);
      assert.equal(finished.result.resizeGeometryObserved, true);
      assert.ok(finished.result.resizeObservationPolls >= 1);
      assert.ok(finished.result.resizeStableObservations >= 1);
      assert.equal(finished.result.ignoredEmulatedMouseEvents, 4);
      assert.equal(finished.result.ignoredBackgroundActivations, 3);
      assert.equal(finished.result.legitimateButtonEvents, 4);
      assert.equal(finished.result.multiButtonHeld, true);
      assert.equal(finished.result.firstUpPreservedRemainingButton, true);
      assert.equal(finished.result.finalUpReachedReleaseBoundary, true);
      assert.equal(finished.result.fixtureFinalButtonsReleased, true);
      assert.equal(finished.result.fixtureFinalCaptureReleased, true);
      assert.ok(finished.result.fixtureCaptureConfirmed || finished.result.fixtureCaptureRefused);
      assert.equal(finished.child.nativeInputFixture, true);
      assert.equal(finished.child.input.setupFailureObserved, true);
      assert.ok(finished.child.input.inputActivationCount >= 1);
      assert.ok(finished.child.input.inputResyncCount >= 1);
      assert.ok(finished.child.input.inputLiveCount >= 1);
      assert.equal(finished.child.input.pointerObservations, 6);
      assert.equal(finished.child.input.wheelObservations, 1);
      assert.equal(finished.child.input.keyObservations, 2);
      assert.ok(finished.child.input.focusObservations >= 2);
      assert.ok(finished.child.input.lossObservations >= 1);
      assert.equal(finished.child.input.separatedPhysicalAndLayoutKey, true);
      assert.equal(finished.child.input.lateRetiringActivationRejected, true);
      assert.equal(finished.child.input.supersededActivationRejected, true);
      results.nativeInputFixture = finished;
    } finally {
      await cleanup(scenario);
    }
  }

  if (backend === "sdl") {
    for (const fixture of [
      {
        name: "stale-before-copy",
        argument: "--phase2-inject-stale-before-copy",
        counter: "staleBeforeCopyDiscards",
      },
      {
        name: "stale-after-copy",
        argument: "--phase2-inject-stale-after-copy",
        counter: "staleAfterCopyDiscards",
      },
      {
        name: "stale-before-install",
        argument: "--phase2-inject-stale-before-install",
        counter: "staleBeforeInstallDiscards",
      },
    ]) {
      const scenario = await launch(fixture.name, [fixture.argument]);
      try {
        const finished = await finish(scenario);
        assert.equal(finished.exitCode, 0);
        assert.equal(finished.result.classification, "graceful-pattern-shutdown");
        assert.equal(finished.result.staleFrameDiscards, 1);
        assert.equal(finished.result[fixture.counter], 1);
        assert.ok(finished.result.geometryChanges >= 3);
        assert.ok(finished.result.surfaceOffers >= 3);
        assert.equal(finished.result.surfaceRetirements, finished.result.surfaceOffers);
        assert.equal(finished.result.frameReleases, finished.result.verifiedFrames);
        assert.equal(finished.result.checksumMismatches, 0);
        assert.equal(finished.child.acceptedFrames, finished.child.releases);
        assert.equal(finished.child.retireRequests, finished.child.surfaceOffers);
        assert.equal(finished.child.retirements, finished.child.surfaceOffers);
        assert.equal(finished.child.finalStatus.mappedGenerations, 0);
        assert.equal(finished.child.finalStatus.mappedBytes, "0");
        results.geometrySupersession[fixture.name] = finished;
      } finally {
        await cleanup(scenario);
      }
    }
  }

  for (let iteration = 0; iteration < 3; iteration++) {
    const scenario = await launch(`normal-${iteration}`);
    try {
      const finished = await finish(scenario);
      assert.equal(finished.exitCode, 0);
      assert.equal(finished.result.classification, "graceful-pattern-shutdown");
      assert.ok(finished.result.verifiedFrames >= 8);
      assert.equal(finished.result.checksumMismatches, 0);
      assert.equal(finished.result.frameReleases, finished.result.verifiedFrames);
      assert.ok(finished.result.surfaceOffers >= 2);
      assert.equal(finished.result.surfaceRetirements, finished.result.surfaceOffers);
      assert.equal(
        finished.result.verifiedFrames,
        finished.result.framesPresented +
          finished.result.supersededFrames +
          finished.result.staleFrameDiscards,
      );
      assert.equal(finished.result.resizeCommandQueued, true);
      assert.equal(finished.result.resizeCommandAccepted, true);
      assert.equal(finished.result.resizeGeometryObserved, true);
      assert.ok(finished.result.resizeObservationPolls >= 1);
      assert.ok(finished.result.resizeStableObservations >= 1);
      if (backend === "sdl") {
        assert.equal(finished.result.providerReleases, 0);
        assert.equal(finished.result.sharedReadCompletions, finished.result.framesPresented);
        assert.equal(finished.result.installationFailures, 0);
        assert.equal(finished.result.adapterOwnedBytes, 0);
        assert.ok(finished.result.peakAdapterOwnedBytes > 0);
        assert.ok(finished.result.peakAdapterOwnedBytes <= finished.result.adapterOwnedLimitBytes);
        assert.equal(finished.result.lockRequiredCopyExercised, true);
        assert.ok(finished.result.maximumPresentationNanoseconds >= 0);
        assert.match(finished.result.viewPngPath, /\.bmp$/);
      } else {
        assert.equal(finished.result.providerReleases, 8);
        assert.equal(finished.result.sharedReadCompletions, 0);
      }
      assert.equal(finished.child.backpressureAttempts, finished.result.surfaceOffers);
      assert.equal(
        finished.child.retryAccepted + finished.child.retryCanceledOnRetire,
        finished.child.backpressureAttempts,
      );
      assert.equal(finished.child.finalStatus.mappedGenerations, 0);
      assert.equal(finished.child.finalStatus.mappedBytes, "0");
      results.normal.push(finished);
    } finally {
      await cleanup(scenario);
    }
  }

  if (backend === "sdl") {
    const scenario = await launch("surface-query-failure", [
      "--phase2-inject-surface-query-failure",
    ]);
    try {
      const finished = await finish(scenario);
      assert.equal(finished.exitCode, 1);
      assert.equal(finished.result.classification, "presentation-update-failure");
      assert.equal(finished.result.detail, "injected-sdl-window-surface-query-failure");
      assert.equal(finished.result.installationFailures, 1);
      assert.equal(finished.result.staleFrameDiscards, 0);
      assert.equal(finished.result.framesPresented, 0);
      assert.equal(finished.result.sharedReadCompletions, 1);
      assert.equal(finished.result.adapterOwnedBytes, 0);
      assert.ok(finished.result.peakAdapterOwnedBytes > 0);
      assert.ok(finished.result.peakAdapterOwnedBytes <= finished.result.adapterOwnedLimitBytes);
      results.surfaceQueryFailure = finished;
    } finally {
      await cleanup(scenario);
    }
  }

  if (backend === "sdl") {
    const scenario = await launch("update-failure", ["--phase2-inject-update-failure"]);
    try {
      const finished = await finish(scenario);
      assert.equal(finished.exitCode, 1);
      assert.equal(finished.result.classification, "presentation-update-failure");
      assert.equal(finished.result.detail, "injected-sdl-update-failure-after-copy");
      assert.equal(finished.result.installationFailures, 1);
      assert.equal(finished.result.providerReleases, 0);
      assert.equal(
        finished.result.sharedReadCompletions,
        finished.result.framesPresented + finished.result.installationFailures,
      );
      assert.ok(
        finished.result.frameReleases >= finished.result.sharedReadCompletions &&
          finished.result.frameReleases <= finished.result.verifiedFrames,
      );
      assert.equal(finished.result.framesPresented, 4);
      assert.equal(finished.result.adapterOwnedBytes, 0);
      assert.ok(finished.result.peakAdapterOwnedBytes <= finished.result.adapterOwnedLimitBytes);
      results.updateFailure = finished;
    } finally {
      await cleanup(scenario);
    }
  }

  if (backend === "sdl") {
    for (const stop of [
      {
        name: "early-close-pending-prepare",
        argument: "--phase2-inject-close-while-prepare-pending",
        reason: "sdl-window-close",
        result: "earlyClosePendingPrepare",
      },
      {
        name: "early-quit-pending-install",
        argument: "--phase2-inject-quit-while-install-pending",
        reason: "sdl-quit",
        result: "earlyQuitPendingInstall",
      },
    ]) {
      const scenario = await launch(stop.name, [stop.argument]);
      try {
        const finished = await finish(scenario);
        assert.equal(finished.exitCode, 1);
        assert.equal(finished.result.classification, "presentation-closed");
        assert.equal(finished.result.detail, stop.reason);
        assert.equal(finished.result.stopReason, stop.reason);
        assert.equal(finished.result.stopRequested, true);
        assert.equal(finished.result.stopEventInjected, true);
        assert.equal(finished.result.imagesCleared, true);
        assert.equal(finished.result.adapterOwnedBytes, 0);
        assert.ok(finished.result.peakAdapterOwnedBytes <= finished.result.adapterOwnedLimitBytes);
        assert.ok(finished.result.peakAdapterOwnedBytes > 1_048_576);
        assert.ok(finished.result.elapsedMilliseconds < 3_500);
        assert.equal(finished.child.classification, "parent-eof");
        if (stop.reason === "sdl-window-close") {
          assert.equal(finished.result.framesPresented, 0);
        } else {
          assert.equal(finished.result.framesPresented, 1);
          assert.equal(finished.result.sharedReadCompletions, 1);
          assert.equal(finished.result.frameReleases, 1);
        }
        results[stop.result] = finished;
      } finally {
        await cleanup(scenario);
      }
    }
  }

  {
    const scenario = await launch("result-allocation-fault", [], {
      YORE_NATIVE_PATTERN_COMMIT_FAULT: "result-allocation-once",
    });
    try {
      const finished = await finish(scenario);
      assert.equal(finished.exitCode, 0);
      assert.equal(finished.result.classification, "graceful-pattern-shutdown");
      assert.ok(finished.result.verifiedFrames >= 8);
      assert.equal(finished.result.checksumMismatches, 0);
      assert.equal(finished.child.acceptedFrames, finished.result.verifiedFrames);
      assert.equal(finished.child.commitFaultObserved, true);
      assert.equal(finished.child.commitFaultCode, "ERR_NATIVE_PATTERN_INJECTED_RESULT");
      assert.equal(finished.child.finalStatus.mappedGenerations, 0);
      results.resultAllocationFault = finished;
    } finally {
      await cleanup(scenario);
    }
  }

  {
    const scenario = await launch("response-property-fault", ["--child-terminal-hold-ms", "300"], {
      YORE_NATIVE_PATTERN_COMMIT_FAULT: "response-property-once",
    });
    try {
      const finished = await finish(scenario);
      assert.equal(finished.exitCode, expectedFailureExit);
      assert.equal(finished.result.classification, "child-crash-or-eof");
      assert.ok(finished.result.verifiedFrames <= 1);
      assert.equal(finished.child.classification, "commit-response-fault");
      assert.equal(finished.child.commitFaultObserved, true);
      assert.equal(finished.child.commitFaultCode, "ERR_NATIVE_PATTERN_INJECTED_RESPONSE");
      assert.equal(finished.child.postFaultDisposed, true);
      assert.equal(finished.child.acceptedFrames, 0);
      results.responsePropertyFault = finished;
    } finally {
      await cleanup(scenario);
    }
  }

  {
    const scenario = await launch("terminal-hold", ["--child-terminal-hold-ms", "300"]);
    try {
      const finished = await finish(scenario);
      assert.equal(finished.exitCode, 0);
      assert.equal(finished.result.classification, "graceful-pattern-shutdown");
      assert.equal(finished.child.cleanupMode, "explicit-dispose-before-terminal-hold");
      results.terminalHold = finished;
    } finally {
      await cleanup(scenario);
    }
  }

  {
    const scenario = await launch("child-crash");
    try {
      await waitFor(
        scenario,
        async () => {
          try {
            const value = JSON.parse(await readFile(scenario.evidence, "utf8"));
            return value.pid === scenario.childPid && value.classification === "handshake"
              ? value
              : null;
          } catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
          }
        },
        "child handshake evidence",
      );
      process.kill(scenario.childPid, 9);
      const exitCode = await bounded(scenario, scenario.exitPromise, "child crash helper exit");
      await bounded(
        scenario,
        Promise.all([scenario.stdout.completed, scenario.stderr.completed]),
        "child crash pipe EOF",
      );
      await observeGone(scenario, [scenario.helperPid, scenario.childPid]);
      const result = parseTagged(scenario.stdout.lines, "PHASE2_RESULT");
      assert.equal(exitCode, expectedFailureExit);
      assert.equal(result.classification, "child-crash-or-eof");
      results.childCrash = { exitCode, result, stderr: scenario.stderr.lines };
      scenario.cleaned = true;
      activeScenarios.delete(scenario);
    } finally {
      await cleanup(scenario);
    }
  }

  {
    const scenario = await launch("helper-crash");
    try {
      await waitFor(
        scenario,
        async () => {
          try {
            const value = JSON.parse(await readFile(scenario.evidence, "utf8"));
            return value.pid === scenario.childPid && value.classification === "handshake"
              ? value
              : null;
          } catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
          }
        },
        "child handshake evidence",
      );
      scenario.processHandle.kill(9);
      const exitCode = await bounded(scenario, scenario.exitPromise, "helper crash exit");
      const child = await waitFor(
        scenario,
        async () => {
          try {
            const value = JSON.parse(await readFile(scenario.evidence, "utf8"));
            return value.pid === scenario.childPid && value.classification !== "handshake"
              ? value
              : null;
          } catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
          }
        },
        "child terminal evidence",
      );
      await observeGone(scenario, [scenario.helperPid, scenario.childPid]);
      await bounded(
        scenario,
        Promise.all([scenario.stdout.completed, scenario.stderr.completed]),
        "helper crash pipe EOF",
      );
      const finished = {
        exitCode,
        result: null,
        child,
        stdout: scenario.stdout.lines,
        stderr: scenario.stderr.lines,
      };
      await persistHandoff(scenario.name, finished);
      assert.notEqual(exitCode, 0);
      const helperCrashTermination = classifyHelperCrashEvidence(child, scenario.childPid);
      assert.ok(
        helperCrashTermination,
        `Unexpected helper-crash child evidence: ${JSON.stringify(child)}`,
      );
      finished.helperCrashTermination = helperCrashTermination;
      await persistHandoff(scenario.name, finished);
      results.helperCrash = {
        exitCode,
        child,
        termination: helperCrashTermination,
        stderr: scenario.stderr.lines,
      };
      scenario.cleaned = true;
      activeScenarios.delete(scenario);
    } finally {
      await cleanup(scenario);
    }
  }
} finally {
  while (activeScenarios.size > 0) await cleanup(activeScenarios.values().next().value);
}

const slotsAfter = await slotFiles();
assert.deepEqual(slotsAfter, slotsBefore, "Pattern backing files leaked");
const evidence = {
  schema: 1,
  classification: "partial-m1-helper-phase2-pattern-probe-pass",
  backend,
  watchdog: {
    scenarioLifetimeMilliseconds: lifetimeMilliseconds,
    stageMilliseconds,
    ownership: "spawn-handle-helper-and-validated-direct-child-only",
    helperCrashClassifierAssertions,
  },
  runs: {
    normal: results.normal.map(({ exitCode, result, child }) => ({ exitCode, result, child })),
    resultAllocationFault: results.resultAllocationFault,
    responsePropertyFault: results.responsePropertyFault,
    terminalHold: results.terminalHold,
    childCrash: results.childCrash,
    helperCrash: results.helperCrash,
    updateFailure: results.updateFailure,
    surfaceQueryFailure: results.surfaceQueryFailure,
    earlyClosePendingPrepare: results.earlyClosePendingPrepare,
    earlyQuitPendingInstall: results.earlyQuitPendingInstall,
    nativeInputFixture: results.nativeInputFixture,
    geometrySupersession: results.geometrySupersession,
    resizeRequestSupersession: results.resizeRequestSupersession,
  },
  cleanup: {
    activeScenarios: activeScenarios.size,
    backingFilesBefore: slotsBefore,
    backingFilesAfter: slotsAfter,
  },
  exclusions: [
    "No physical input, live drag, or hard-bounded SDL update timing evidence",
    "No CanvasKit, renderer, IME, accessibility, or public GUI API",
  ],
};
await writeFile(
  resolve(outputDirectory, backend === "sdl" ? "probe-sdl.json" : "probe.json"),
  `${JSON.stringify(evidence, null, 2)}\n`,
);
console.log(JSON.stringify(evidence, null, 2));
