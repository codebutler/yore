#!/usr/bin/env bun
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const outputDirectory = "/private/tmp/yore-native-helper-phase1";
const bundle = resolve(outputDirectory, "YoreNativeHelperPhase1.app");
const helper = resolve(bundle, "Contents/MacOS/YoreAppKitHost");
const bundledBun = resolve(bundle, "Contents/Resources/runtime/bun");
const faultFixture = resolve(repository, "scripts/native/helper-phase1-fault-fixture.mjs");
const scenarioLifetimeMilliseconds = 10_000;
const stageBudgetMilliseconds = 8_500;
const malformedReadyStressIterations = 8;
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

function terminateValidatedPid(pid) {
  if (!pid || !processAlive(pid)) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

function collectLines(stream) {
  const lines = [];
  let remainder = "";
  let reader;
  const completed = (async () => {
    reader = stream.getReader();
    const decoder = new TextDecoder();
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
  return {
    lines,
    completed,
    cancel: async () => {
      if (reader) await reader.cancel();
    },
  };
}

function parseTagged(lines, tag) {
  const line = lines.find((candidate) => candidate.startsWith(`${tag} `));
  return line ? JSON.parse(line.slice(tag.length + 1)) : null;
}

function remainingMilliseconds(scenario, cleanup = false) {
  const deadline = cleanup ? scenario.lifetimeDeadline : scenario.stageDeadline;
  return Math.max(0, deadline - performance.now());
}

async function bounded(scenario, promise, stage, { cleanup = false } = {}) {
  const remaining = remainingMilliseconds(scenario, cleanup);
  if (remaining <= 0) throw new Error(`${scenario.name}: scenario lifetime expired at ${stage}`);
  const outcome = await Promise.race([
    Promise.resolve(promise).then((value) => ({ kind: "value", value })),
    Bun.sleep(remaining).then(() => ({ kind: "timeout" })),
  ]);
  if (outcome.kind === "timeout")
    throw new Error(`${scenario.name}: scenario lifetime expired at ${stage}`);
  return outcome.value;
}

async function pollWithin(scenario, predicate, stage) {
  while (remainingMilliseconds(scenario) > 0) {
    const value = await bounded(scenario, Promise.resolve().then(predicate), `${stage} predicate`);
    if (value) return value;
    await bounded(
      scenario,
      Bun.sleep(Math.min(10, remainingMilliseconds(scenario))),
      `${stage} wait`,
    );
  }
  throw new Error(`${scenario.name}: scenario lifetime expired at ${stage}`);
}

async function observePidsGone(scenario, pids, stage, { cleanup = false } = {}) {
  const tracked = [...new Set(pids.filter((pid) => Number.isSafeInteger(pid) && pid > 1))];
  const startedAt = performance.now();
  while (remainingMilliseconds(scenario, cleanup) > 0) {
    const alive = tracked.filter(processAlive);
    if (alive.length === 0)
      return { elapsedMilliseconds: performance.now() - startedAt, observedPids: tracked };
    await bounded(
      scenario,
      Bun.sleep(Math.min(5, remainingMilliseconds(scenario, cleanup))),
      `${stage} observation wait`,
      { cleanup },
    );
  }
  const alive = tracked.filter(processAlive);
  throw new Error(`${scenario.name}: ${stage} left live PIDs ${alive.join(",")}`);
}

async function listDirectChildren(scenario, helperPid, { cleanup = false } = {}) {
  const query = Bun.spawn(["/usr/bin/pgrep", "-P", String(helperPid)], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdoutPromise = new Response(query.stdout).text();
  const stderrPromise = new Response(query.stderr).text();
  try {
    const exitCode = await bounded(scenario, query.exited, "direct-child query exit", {
      cleanup,
    });
    const [stdout, stderr] = await bounded(
      scenario,
      Promise.all([stdoutPromise, stderrPromise]),
      "direct-child query pipe EOF",
      { cleanup },
    );
    if (exitCode === 1) return [];
    assert.equal(exitCode, 0, `pgrep failed for ${helperPid}: ${stderr}`);
    return stdout
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(Number)
      .filter((pid) => Number.isSafeInteger(pid) && pid > 1);
  } catch (error) {
    query.kill("SIGKILL");
    throw error;
  }
}

async function cleanupScenario(scenario) {
  if (!scenario) return null;
  if (scenario.cleaned) return scenario.cleanupReport;
  if (scenario.cleanupPromise) return scenario.cleanupPromise;
  scenario.cleanupPromise = (async () => {
    const startedAt = performance.now();
    const report = {
      status: "cleanup-failed",
      startedWithHelperExited: scenario.helperExited,
      helperPid: scenario.processHandle.pid,
      validatedChildPids: scenario.ownedChildPid ? [scenario.ownedChildPid] : [],
      discoveredChildPids: [],
      helperExitCode: null,
      childDeathObservation: null,
      naturalPipeEof: false,
      readerCancellation: "not-needed",
      elapsedMilliseconds: 0,
      errors: [],
    };
    const recordError = (stage, error) => {
      report.errors.push({ stage, message: String(error?.message ?? error) });
    };
    const children = new Set(report.validatedChildPids);
    try {
      report.discoveredChildPids = await listDirectChildren(scenario, scenario.processHandle.pid, {
        cleanup: true,
      });
      for (const pid of report.discoveredChildPids) children.add(pid);
    } catch (error) {
      recordError("child-discovery", error);
    }

    for (const pid of children) {
      try {
        terminateValidatedPid(pid);
      } catch (error) {
        recordError(`signal-child-${pid}`, error);
      }
    }
    try {
      if (!scenario.helperExited) scenario.processHandle.kill("SIGKILL");
    } catch (error) {
      recordError("signal-helper-handle", error);
    }
    try {
      report.helperExitCode = await bounded(scenario, scenario.exitPromise, "cleanup helper exit", {
        cleanup: true,
      });
    } catch (error) {
      recordError("helper-exit", error);
    }
    for (const pid of children) {
      try {
        terminateValidatedPid(pid);
      } catch (error) {
        recordError(`resignal-child-${pid}`, error);
      }
    }
    try {
      report.childDeathObservation = await observePidsGone(
        scenario,
        [...children],
        "cleanup child death",
        { cleanup: true },
      );
    } catch (error) {
      recordError("child-death", error);
    }
    try {
      await bounded(
        scenario,
        Promise.all([scenario.stdout.completed, scenario.stderr.completed]),
        "cleanup natural pipe EOF",
        { cleanup: true },
      );
      report.naturalPipeEof = true;
    } catch (error) {
      recordError("natural-pipe-eof", error);
      try {
        if (remainingMilliseconds(scenario, true) <= 0)
          throw new Error(`${scenario.name}: no lifetime remained for reader cancellation`);
        await bounded(
          scenario,
          Promise.all([scenario.stdout.cancel(), scenario.stderr.cancel()]),
          "cleanup reader cancellation",
          { cleanup: true },
        );
        report.readerCancellation = "completed-after-pipe-failure";
      } catch (cancelError) {
        report.readerCancellation = "failed";
        recordError("reader-cancellation", cancelError);
      }
    }
    report.elapsedMilliseconds = performance.now() - startedAt;
    if (report.errors.length > 0) {
      scenario.cleanupFailure = report;
      scenario.resolution = "cleanup-failed";
      throw new AggregateError(
        report.errors.map((entry) => new Error(`${entry.stage}: ${entry.message}`)),
        `${scenario.name}: cleanup did not reach an accepted terminal state`,
      );
    }
    report.status = "cleaned-after-failure";
    scenario.cleaned = true;
    scenario.cleanupReport = report;
    scenario.resolution = report.status;
    activeScenarios.delete(scenario);
    return report;
  })();
  try {
    return await scenario.cleanupPromise;
  } finally {
    scenario.cleanupPromise = null;
  }
}

function startScenario(name, command, evidencePath = null) {
  const processHandle = Bun.spawn(command, {
    cwd: bundle,
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: "/private/tmp" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const startedAt = performance.now();
  const scenario = {
    name,
    evidencePath,
    processHandle,
    stdout: collectLines(processHandle.stdout),
    stderr: collectLines(processHandle.stderr),
    stageDeadline: startedAt + stageBudgetMilliseconds,
    lifetimeDeadline: startedAt + scenarioLifetimeMilliseconds,
    helperExited: false,
    cleaned: false,
    accepted: false,
    resolution: "active",
    cleanupFailure: null,
    cleanupReport: null,
    cleanupPromise: null,
    reportedReady: null,
    ready: null,
    ownedChildPid: null,
  };
  scenario.exitPromise = processHandle.exited.then((exitCode) => {
    scenario.helperExited = true;
    return exitCode;
  });
  activeScenarios.add(scenario);
  return scenario;
}

async function validateReady(scenario) {
  const reported = await pollWithin(
    scenario,
    () => parseTagged(scenario.stdout.lines, "PHASE1_READY"),
    "READY",
  );
  scenario.reportedReady = reported;
  assert.ok(reported && typeof reported === "object", `${scenario.name}: READY is not an object`);
  assert.ok(
    Number.isSafeInteger(reported.helperPid) && reported.helperPid > 1,
    `${scenario.name}: READY helper PID is invalid`,
  );
  assert.equal(
    reported.helperPid,
    scenario.processHandle.pid,
    `${scenario.name}: READY helper PID did not match spawned process`,
  );
  assert.ok(
    Number.isSafeInteger(reported.childPid) && reported.childPid > 1,
    `${scenario.name}: READY child PID is invalid`,
  );
  const directChildren = await listDirectChildren(scenario, scenario.processHandle.pid);
  assert.ok(
    directChildren.includes(reported.childPid),
    `${scenario.name}: READY child PID was not a direct child of the spawned helper`,
  );
  scenario.ownedChildPid = reported.childPid;
  scenario.ready = reported;
  return reported;
}

async function launchScenario(name, helperArguments, { closeStdin = false } = {}) {
  const evidencePath = resolve(outputDirectory, `${name}-child.json`);
  await rm(evidencePath, { force: true });
  const argumentsWithEvidence = [
    "--child-evidence",
    evidencePath,
    "--deadline-ms",
    "7000",
    ...helperArguments,
  ];
  const command = closeStdin
    ? [
        "/bin/sh",
        "-c",
        'exec 0<&-; exec "$@"',
        "phase1-low-descriptor",
        helper,
        ...argumentsWithEvidence,
      ]
    : [helper, ...argumentsWithEvidence];
  const scenario = startScenario(name, command, evidencePath);
  try {
    await validateReady(scenario);
    return scenario;
  } catch (error) {
    await cleanupScenario(scenario);
    throw error;
  }
}

async function finishScenario(scenario, expectedExitCode) {
  const exitCode = await bounded(scenario, scenario.exitPromise, "helper exit");
  await bounded(
    scenario,
    Promise.all([scenario.stdout.completed, scenario.stderr.completed]),
    "stdout/stderr EOF",
  );
  assert.equal(
    exitCode,
    expectedExitCode,
    `${scenario.name}: unexpected exit ${exitCode}: ${scenario.stderr.lines.join("\n")}\n${scenario.stdout.lines.join("\n")}`,
  );
  return {
    exitCode,
    stderr: scenario.stderr.lines,
    stdout: scenario.stdout.lines,
    result: parseTagged(scenario.stdout.lines, "PHASE1_RESULT"),
  };
}

async function readEvidence(scenario, stage) {
  const text = await bounded(
    scenario,
    readFile(scenario.evidencePath, "utf8"),
    `${stage} evidence read`,
  );
  return JSON.parse(text);
}

async function waitForEvidenceClassification(scenario, classification, stage) {
  return pollWithin(
    scenario,
    async () => {
      try {
        const value = await bounded(
          scenario,
          readFile(scenario.evidencePath, "utf8"),
          `${stage} evidence read`,
        );
        const parsed = JSON.parse(value);
        return parsed.classification === classification ? parsed : null;
      } catch (error) {
        if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
        throw error;
      }
    },
    stage,
  );
}

async function observeOwnedProcessesDead(scenario, stage) {
  const pids = [scenario.processHandle.pid];
  if (scenario.ownedChildPid) pids.push(scenario.ownedChildPid);
  return observePidsGone(scenario, pids, stage);
}

function acceptScenario(scenario) {
  assert.ok(activeScenarios.has(scenario), `${scenario.name}: scenario ownership ended too early`);
  scenario.accepted = true;
  scenario.resolution = "accepted";
  activeScenarios.delete(scenario);
}

function assertIdleBound(result) {
  const cpuRatio = result.helperProcessCpuMicroseconds / (result.elapsedMilliseconds * 1000);
  const supervisorTicksPerSecond = result.supervisorTicks / (result.elapsedMilliseconds / 1000);
  assert.ok(cpuRatio < 0.25, `helper process CPU ratio was ${cpuRatio}`);
  assert.ok(supervisorTicksPerSecond < 250, `supervisor tick rate was ${supervisorTicksPerSecond}`);
  return { cpuRatio, supervisorTicksPerSecond };
}

let sentinel;
try {
  sentinel = Bun.spawn(["/bin/sleep", "30"], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });

  const malformedReadyCases = [];
  for (let iteration = 0; iteration < malformedReadyStressIterations; iteration++) {
    const malformedReady = startScenario(`malformed-ready-${iteration + 1}`, [
      bundledBun,
      faultFixture,
      "--reported-pid",
      String(sentinel.pid),
    ]);
    const fixture = await pollWithin(
      malformedReady,
      () => parseTagged(malformedReady.stdout.lines, "PHASE1_FIXTURE"),
      "fault fixture ownership evidence",
    );
    let malformedReadyError;
    try {
      await validateReady(malformedReady);
      assert.fail("Malformed READY unexpectedly passed ownership validation");
    } catch (error) {
      malformedReadyError = error;
    }
    const cleanup = await cleanupScenario(malformedReady);
    assert.match(malformedReadyError.message, /READY child PID was not a direct child/);
    assert.equal(cleanup.status, "cleaned-after-failure");
    assert.equal(cleanup.naturalPipeEof, true);
    assert.equal(processAlive(malformedReady.processHandle.pid), false);
    assert.equal(processAlive(fixture.ownedChildPid), false);
    assert.equal(processAlive(sentinel.pid), true, "Malformed READY cleanup signaled the sentinel");
    malformedReadyCases.push({
      iteration: iteration + 1,
      rejection: malformedReadyError.message,
      spawnedHelperPid: malformedReady.processHandle.pid,
      reportedReady: malformedReady.reportedReady,
      fixtureOwnedChildPid: fixture.ownedChildPid,
      cleanup,
      ownedProcessesCleaned: true,
      sentinelAliveAfterCleanup: true,
    });
  }
  const malformedReadyEvidence = {
    iterations: malformedReadyStressIterations,
    allOwnedProcessesCleaned: true,
    sentinelAliveAfterEveryCleanup: true,
    cases: malformedReadyCases,
  };

  const normal = await launchScenario("normal", ["--shutdown-after", "50"]);
  const normalOutcome = await finishScenario(normal, 0);
  assert.equal(normalOutcome.result.classification, "graceful-shutdown");
  assert.equal(normalOutcome.result.shutdownAck, true);
  assert.equal(normalOutcome.result.eof, true);
  const normalChild = await readEvidence(normal, "normal child");
  assert.equal(normalChild.classification, "graceful-shutdown");
  assert.equal(normalChild.cleanupMode, "napi-env-cleanup");
  assert.equal(normalChild.ownership.reusedDescriptor, 3);
  assert.equal(normalChild.ownership.reusedDescriptorPreserved, true);
  assert.equal(normalChild.ownership.repeatedOpenCode, "ERR_NATIVE_HELPER_CLAIMED");
  assert.equal(normalChild.ownership.workerOpenResult.code, "ERR_NATIVE_HELPER_THREAD");
  assert.equal(normalChild.ownership.closeOnExec, true);
  assert.equal(normalChild.ordering.preAckHeartbeatCode, "ERR_NATIVE_HELPER_STATE");
  assert.equal(normalChild.ordering.repeatedAckCode, "ERR_NATIVE_HELPER_STATE");
  await observeOwnedProcessesDead(normal, "normal owned process death");
  const normalIdle = assertIdleBound(normalOutcome.result);
  acceptScenario(normal);

  const terminalHold = await launchScenario("terminal-hold", [
    "--shutdown-after",
    "12",
    "--child-terminal-hold-ms",
    "500",
  ]);
  const terminalHoldOutcome = await finishScenario(terminalHold, 0);
  assert.equal(terminalHoldOutcome.result.classification, "graceful-shutdown");
  assert.equal(terminalHoldOutcome.result.eofBeforeChildExit, true);
  assert.ok(terminalHoldOutcome.result.eofToChildExitMilliseconds >= 400);
  const terminalHoldChild = await readEvidence(terminalHold, "terminal-hold child");
  assert.equal(terminalHoldChild.cleanupMode, "explicit-dispose-before-terminal-hold");
  await observeOwnedProcessesDead(terminalHold, "terminal-hold owned process death");
  const terminalHoldIdle = assertIdleBound(terminalHoldOutcome.result);
  acceptScenario(terminalHold);

  const lowDescriptor = await launchScenario("low-descriptor", ["--shutdown-after", "5"], {
    closeStdin: true,
  });
  const lowDescriptorOutcome = await finishScenario(lowDescriptor, 0);
  assert.equal(lowDescriptorOutcome.result.classification, "graceful-shutdown");
  await readEvidence(lowDescriptor, "low-descriptor child");
  await observeOwnedProcessesDead(lowDescriptor, "low-descriptor owned process death");
  acceptScenario(lowDescriptor);

  const childCrash = await launchScenario("child-crash", ["--shutdown-after", "1000"]);
  await waitForEvidenceClassification(childCrash, "handshake", "child-crash handshake");
  terminateValidatedPid(childCrash.ownedChildPid);
  const childCrashOutcome = await finishScenario(childCrash, 2);
  assert.equal(childCrashOutcome.result.classification, "child-crash-or-eof");
  await observeOwnedProcessesDead(childCrash, "child-crash owned process death");
  acceptScenario(childCrash);

  const parentCrash = await launchScenario("parent-crash", ["--shutdown-after", "1000"]);
  await waitForEvidenceClassification(parentCrash, "handshake", "parent-crash handshake");
  parentCrash.processHandle.kill("SIGKILL");
  const parentCrashExit = await bounded(parentCrash, parentCrash.exitPromise, "killed helper exit");
  assert.equal(parentCrashExit, 137);
  const parentCrashChild = await waitForEvidenceClassification(
    parentCrash,
    "parent-eof",
    "child parent-EOF",
  );
  await pollWithin(
    parentCrash,
    () => !processAlive(parentCrash.ownedChildPid),
    "orphan child exit",
  );
  await bounded(
    parentCrash,
    Promise.all([parentCrash.stdout.completed, parentCrash.stderr.completed]),
    "crash stdout/stderr EOF",
  );
  await observeOwnedProcessesDead(parentCrash, "parent-crash owned process death");
  acceptScenario(parentCrash);

  const postExitAcceptance = await launchScenario("post-exit-acceptance", [
    "--shutdown-after",
    "5",
  ]);
  const postExitOutcome = await finishScenario(postExitAcceptance, 0);
  assert.equal(postExitOutcome.result.classification, "graceful-shutdown");
  await readEvidence(postExitAcceptance, "post-exit child");
  assert.ok(
    activeScenarios.has(postExitAcceptance),
    "Post-exit scenario ownership ended before acceptance checks",
  );
  let postExitAcceptanceError;
  let postExitCleanup;
  try {
    assert.fail("injected-post-exit-acceptance-failure");
  } catch (error) {
    postExitAcceptanceError = error;
    postExitCleanup = await cleanupScenario(postExitAcceptance);
  }
  assert.match(postExitAcceptanceError.message, /injected-post-exit-acceptance-failure/);
  assert.equal(activeScenarios.has(postExitAcceptance), false);
  assert.equal(postExitCleanup.status, "cleaned-after-failure");
  await observePidsGone(
    postExitAcceptance,
    [postExitAcceptance.processHandle.pid, postExitAcceptance.ownedChildPid],
    "post-exit cleaned process death",
    { cleanup: true },
  );
  assert.equal(
    processAlive(sentinel.pid),
    true,
    "Post-exit acceptance cleanup signaled the sentinel",
  );
  const postExitAcceptanceEvidence = {
    injectedFailure: postExitAcceptanceError.message,
    remainedOwnedThroughAcceptance: true,
    cleanup: postExitCleanup,
    ownedProcessesCleaned: true,
    sentinelAliveAfterCleanup: true,
  };

  assert.equal(activeScenarios.size, 0, "All accepted or cleaned scenarios must be released");
  assert.equal(processAlive(sentinel.pid), true, "Sentinel did not survive fault verification");
  sentinel.kill("SIGKILL");
  const sentinelTeardown = await Promise.race([
    sentinel.exited.then((exitCode) => ({ kind: "exit", exitCode })),
    Bun.sleep(1000).then(() => ({ kind: "timeout" })),
  ]);
  assert.equal(sentinelTeardown.kind, "exit", "Sentinel fixture teardown timed out");
  const evidence = {
    schema: 3,
    classification: "partial-m1-helper-phase1-verified",
    launchMode: "direct-bundled-app-main-executable",
    scenarioLifetimeMilliseconds,
    stageBudgetMilliseconds,
    protocol: JSON.parse(await readFile(resolve(outputDirectory, "build.json"), "utf8"))
      .protocolResult,
    faultInjection: {
      malformedReady: malformedReadyEvidence,
      postExitAcceptance: postExitAcceptanceEvidence,
      sentinelFixtureTeardown: sentinelTeardown,
    },
    scenarios: {
      normal: {
        ownershipResolution: normal.resolution,
        ready: normal.ready,
        result: normalOutcome.result,
        child: normalChild,
        idle: normalIdle,
      },
      terminalHold: {
        ownershipResolution: terminalHold.resolution,
        ready: terminalHold.ready,
        result: terminalHoldOutcome.result,
        child: terminalHoldChild,
        idle: terminalHoldIdle,
      },
      lowDescriptor: {
        ownershipResolution: lowDescriptor.resolution,
        ready: lowDescriptor.ready,
        result: lowDescriptorOutcome.result,
      },
      childCrash: {
        ownershipResolution: childCrash.resolution,
        ready: childCrash.ready,
        result: childCrashOutcome.result,
      },
      parentCrash: {
        ownershipResolution: parentCrash.resolution,
        ready: parentCrash.ready,
        child: parentCrashChild,
        helperExit: parentCrashExit,
      },
    },
    limitations: [
      "Phase 1 proves transport/process ownership only; it creates no NSWindow and transports no pixels.",
      "No physical input, live drag/resize, real IME, VoiceOver, or accessibility interaction is claimed.",
      "The native-synthetic performWindowDragWithEvent probe returned immediately and is not a live-resize proxy; the physical tracking gate remains unresolved.",
    ],
  };
  await writeFile(
    resolve(outputDirectory, "phase1-probe.json"),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
  console.log(JSON.stringify(evidence, null, 2));
} catch (error) {
  const cleanupResults = await Promise.allSettled(
    [...activeScenarios].map((scenario) => cleanupScenario(scenario)),
  );
  const cleanupFailures = cleanupResults
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason);
  if (cleanupFailures.length > 0)
    throw new AggregateError(
      [error, ...cleanupFailures],
      "Phase-1 probe failed and one or more scenarios retained failed cleanup ownership",
    );
  throw error;
} finally {
  if (sentinel && processAlive(sentinel.pid)) sentinel.kill("SIGKILL");
  if (sentinel) await Promise.race([sentinel.exited.catch(() => {}), Bun.sleep(1000)]);
}
