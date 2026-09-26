#!/usr/bin/env bun
import assert from "node:assert/strict";
import { APP_TABLE } from "../../shell/app-table.ts";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";

import { selectVerifiedNativeDesktopPackage } from "./native-desktop-package-record.mjs";

const packageDirectory = "/private/tmp/yore-native-helper-phase2-sdl";
const packageEvidencePath =
  process.env.YORE_NATIVE_DESKTOP_PACKAGE_EVIDENCE ??
  resolve(packageDirectory, "package-catalog.json");
const packageSelection = await selectVerifiedNativeDesktopPackage({
  packageEvidencePath,
  ...(process.env.YORE_NATIVE_DESKTOP_BUNDLE
    ? { bundleOverride: process.env.YORE_NATIVE_DESKTOP_BUNDLE }
    : {}),
});
const desktopInputAcceptance = process.env.YORE_NATIVE_DESKTOP_INPUT_FIXTURE === "1";
const brushMode = process.env.YORE_NATIVE_DESKTOP_BRUSH_MODE;
const desktopShell = process.env.YORE_NATIVE_DESKTOP_SHELL === "1";
const shellVfsRoot = resolve(
  homedir(),
  "Library/Application Support/Yore Native Test/desktop-shell-probe",
);
assert.ok(
  !desktopShell || (!brushMode && !desktopInputAcceptance),
  "Shell and app fixtures are exclusive",
);
assert.ok(
  brushMode === undefined || brushMode === "draw" || brushMode === "reopen",
  "YORE_NATIVE_DESKTOP_BRUSH_MODE must be draw or reopen",
);
assert.ok(!(desktopInputAcceptance && brushMode), "Brush and Calculator fixtures are exclusive");
const brushVfsRoot = process.env.YORE_NATIVE_DESKTOP_BRUSH_VFS_ROOT;
if (brushMode) {
  assert.ok(
    typeof brushVfsRoot === "string" &&
      isAbsolute(brushVfsRoot) &&
      brushVfsRoot.startsWith("/private/tmp/"),
    "Brush fixture requires an absolute /private/tmp VFS root",
  );
}
const { bundle, packaged, actual: bundledBinaryHashes } = packageSelection;
const outputDirectory =
  process.env.YORE_NATIVE_DESKTOP_OUTPUT ??
  (await mkdtemp("/private/tmp/yore-native-desktop-catalog-"));
const { helper } = packageSelection.paths;
const childEvidencePath = resolve(outputDirectory, "desktop-child.json");
const capturePath = resolve(outputDirectory, "desktop-native-surface.bmp");
const handoffPath = resolve(outputDirectory, "desktop-handoff.json");
const probeEvidencePath = resolve(outputDirectory, "probe-desktop.json");
const fixtureSidecarPath = `${childEvidencePath}.fixture.json`;
const lifetimeMilliseconds = 20_000;
const stageMilliseconds = 17_000;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

await mkdir(outputDirectory, { recursive: true });
if (!brushMode) await mkdir(resolve(outputDirectory, "vfs"), { recursive: true });
if (brushMode) await mkdir(brushVfsRoot, { recursive: true });
if (brushMode)
  await writeFile(
    fixtureSidecarPath,
    `${JSON.stringify({ schema: 1, kind: "brush", mode: brushMode, vfsRoot: brushVfsRoot }, null, 2)}\n`,
  );

if (desktopShell) {
  await mkdir(shellVfsRoot, { recursive: true });
  await writeFile(
    fixtureSidecarPath,
    JSON.stringify({ schema: 1, kind: "desktop", vfsRoot: shellVfsRoot }),
  );
}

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

function tagged(lines, tag) {
  const line = lines.find((value) => value.startsWith(`${tag} `));
  return line ? JSON.parse(line.slice(tag.length + 1)) : null;
}

function bounded(scenario, promise, stage, cleanup = false) {
  const deadline = cleanup ? scenario.lifetimeDeadline : scenario.stageDeadline;
  const remaining = Math.max(0, deadline - performance.now());
  if (remaining === 0) throw new Error(`Desktop probe deadline at ${stage}`);
  return Promise.race([
    Promise.resolve(promise).then((value) => ({ value })),
    Bun.sleep(remaining).then(() => ({ timeout: true })),
  ]).then((result) => {
    if (result.timeout) throw new Error(`Desktop probe deadline at ${stage}`);
    return result.value;
  });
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
  throw new Error(`Desktop probe deadline at ${stage}`);
}

async function directChildren(scenario, pid, cleanup = false) {
  const query = Bun.spawn(["/usr/bin/pgrep", "-P", String(pid)], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await bounded(
    scenario,
    Promise.all([
      query.exited,
      new Response(query.stdout).text(),
      new Response(query.stderr).text(),
    ]),
    "direct-child query",
    cleanup,
  );
  if (exitCode === 1) return [];
  assert.equal(exitCode, 0, stderr);
  return stdout
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(Number)
    .filter((value) => Number.isSafeInteger(value) && value > 1);
}

async function slotFiles() {
  return (await readdir("/private/tmp"))
    .filter((name) => name.startsWith("yore-native-pixel-"))
    .sort();
}

const slotsBefore = await slotFiles();
const helperArguments = [
  helper,
  "--phase2-desktop",
  "--child-evidence",
  childEvidencePath,
  "--phase2-view-png",
  capturePath,
  "--deadline-ms",
  "15000",
];
if (desktopInputAcceptance) helperArguments.push("--phase2-desktop-input-fixture");
const processHandle = Bun.spawn(helperArguments, {
  stdin: "ignore",
  stdout: "pipe",
  stderr: "pipe",
  env: process.env,
});
const startedAt = performance.now();
const scenario = {
  processHandle,
  helperPid: processHandle.pid,
  childPid: null,
  ownedChildPids: new Set(),
  stdout: collect(processHandle.stdout),
  stderr: collect(processHandle.stderr),
  exitPromise: processHandle.exited,
  stageDeadline: startedAt + stageMilliseconds,
  lifetimeDeadline: startedAt + lifetimeMilliseconds,
  cleaned: false,
};
let evidence;
let failure;
let handoff = {
  schema: 1,
  stage: "spawned",
  helperPid: scenario.helperPid,
  childPid: null,
  bundle,
  stdout: [],
  stderr: [],
};

async function persistHandoff(values = {}) {
  handoff = {
    ...handoff,
    ...values,
    stdout: scenario.stdout.lines,
    stderr: scenario.stderr.lines,
  };
  await bounded(
    scenario,
    writeFile(handoffPath, `${JSON.stringify(handoff, null, 2)}\n`),
    "handoff write",
    true,
  );
}

async function observeGone(pids, cleanup = false) {
  await waitFor(scenario, () => pids.every((pid) => !processAlive(pid)), "process death", cleanup);
}

async function cleanup() {
  if (scenario.cleaned) return;
  const cleanupErrors = [];
  try {
    if (processAlive(scenario.helperPid)) {
      const direct = await directChildren(scenario, scenario.helperPid, true);
      for (const pid of direct) scenario.ownedChildPids.add(pid);
    }
  } catch (error) {
    cleanupErrors.push(error);
  }
  for (const pid of scenario.ownedChildPids) {
    try {
      if (processAlive(pid)) process.kill(pid, 9);
    } catch (error) {
      if (error.code !== "ESRCH") cleanupErrors.push(error);
    }
  }
  try {
    if (processAlive(scenario.helperPid)) scenario.processHandle.kill(9);
  } catch (error) {
    if (error.code !== "ESRCH") cleanupErrors.push(error);
  }
  try {
    await bounded(scenario, scenario.exitPromise, "cleanup helper exit", true);
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    await observeGone([scenario.helperPid, ...scenario.ownedChildPids], true);
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    await bounded(
      scenario,
      Promise.all([scenario.stdout.completed, scenario.stderr.completed]),
      "cleanup natural pipe EOF",
      true,
    );
  } catch (error) {
    cleanupErrors.push(error);
    try {
      await bounded(
        scenario,
        Promise.all([scenario.stdout.cancel(), scenario.stderr.cancel()]),
        "cleanup pipe cancellation",
        true,
      );
    } catch (cancelError) {
      cleanupErrors.push(cancelError);
    }
  }
  scenario.cleaned = cleanupErrors.length === 0;
  if (cleanupErrors.length)
    throw new AggregateError(cleanupErrors, "Desktop probe cleanup did not complete");
}

try {
  const ready = await waitFor(
    scenario,
    () => tagged(scenario.stdout.lines, "PHASE2_READY"),
    "READY",
  );
  assert.equal(ready.helperPid, scenario.helperPid);
  const direct = await waitFor(
    scenario,
    async () => {
      const values = await directChildren(scenario, scenario.helperPid);
      return values.includes(ready.childPid) ? values : null;
    },
    "validated direct child",
  );
  assert.equal(direct.length, 1);
  scenario.childPid = ready.childPid;
  scenario.ownedChildPids.add(ready.childPid);
  await persistHandoff({ stage: "validated-ready", childPid: scenario.childPid });

  const exitCode = await bounded(scenario, scenario.exitPromise, "helper exit");
  await bounded(
    scenario,
    Promise.all([scenario.stdout.completed, scenario.stderr.completed]),
    "natural pipe EOF",
  );
  await observeGone([scenario.helperPid, scenario.childPid]);

  const result = tagged(scenario.stdout.lines, "PHASE2_RESULT");
  const child = JSON.parse(
    await bounded(scenario, readFile(childEvidencePath, "utf8"), "child evidence"),
  );
  let capture = null;
  try {
    capture = await bounded(scenario, readFile(capturePath), "native surface bitmap");
  } catch {}
  const slotsAfter = await slotFiles();
  await persistHandoff({
    stage: "natural-exit-evidence-collected",
    exitCode,
    result,
    child,
    captureBytes: capture?.byteLength ?? null,
    slotsBefore,
    slotsAfter,
  });

  assert.equal(exitCode, 0);
  assert.ok(result, `Missing PHASE2_RESULT; stderr: ${scenario.stderr.lines.join("\n")}`);
  assert.equal(result.classification, "graceful-bgra-session-shutdown");
  assert.ok(capture, "Native surface bitmap was not produced");
  assert.equal(result.surfaceOffers, 2);
  assert.equal(result.surfaceRejections, 0);
  assert.equal(result.surfaceRetirements, 2);
  assert.equal(result.frameReleases, result.verifiedFrames);
  assert.equal(
    result.verifiedFrames,
    result.framesPresented +
      result.preparationFailures +
      result.supersededFrames +
      result.staleFrameDiscards,
  );
  assert.equal(
    result.sharedReadCompletions,
    result.framesPresented +
      result.staleAfterCopyDiscards +
      result.stalePreparedDiscards +
      result.staleBeforeInstallDiscards,
  );
  assert.equal(result.checksumMismatches, 0);
  assert.equal(result.preparationFailures, 0);
  assert.equal(result.installationFailures, 0);
  assert.equal(result.staleFrameDiscards, 0);
  assert.equal(result.initialLogicalWidth, 960);
  assert.equal(result.resizedLogicalWidth, 1024);
  assert.ok(result.initialScale > 0 && result.resizedScale > 0);
  assert.equal(result.resizeCommandQueued, true);
  assert.equal(result.resizeCommandAccepted, true);
  assert.equal(result.resizeGeometryObserved, true);
  assert.ok(result.geometryChanges >= 2);
  assert.equal(result.adapterOwnedBytes, 0);
  assert.equal(result.capturedView, true);
  assert.equal(result.imagesCleared, true);
  assert.equal(result.bitmapWidth, 1024 * result.resizedScale);
  assert.equal(result.bitmapHeight, 720 * result.resizedScale);
  assert.ok(capture.byteLength > 54);
  assert.equal(result.shutdownRequested, true);
  assert.equal(result.shutdownAck, true);
  assert.equal(result.cleanEof, true);
  if (desktopInputAcceptance) {
    assert.equal(result.nativeInputFixtureInjected, true);
    assert.equal(result.desktopCatalogInputFixtureStages, 4);
    assert.notEqual(result.fixtureCaptureConfirmed, result.fixtureCaptureRefused);
    assert.equal(result.fixtureFinalButtonsReleased, true);
    assert.equal(result.fixtureFinalCaptureReleased, true);
  }

  assert.equal(child.classification, "graceful-native-catalog-shutdown");
  assert.equal(child.pid, scenario.childPid);
  assert.equal(child.parentPid, scenario.helperPid);
  assert.equal(child.catalog.composition, "APPS/createDesktopAppRuntime semantic multi-root");
  assert.deepEqual(
    child.catalog.acceptanceFixture,
    desktopShell
      ? { mode: "desktop", vfsRoot: shellVfsRoot }
      : brushMode
        ? { appId: "brush", instances: 1, mode: brushMode }
        : { appId: "calc", instances: 2 },
  );
  assert.equal(child.catalog.directAppImport, false);
  assert.equal(child.catalog.directCalculatorImport, false);
  const live = child.catalog.live;
  const final = child.catalog.final;
  assert.equal(live.catalogSize, Object.keys(APP_TABLE).length);
  assert.equal(live.windows, desktopShell ? 0 : brushMode ? 1 : 2);
  assert.equal(live.roots, brushMode ? 1 : 2);
  if (desktopShell) assert.deepEqual(live.buttonCounts, []);
  else if (brushMode) assert.equal(live.buttonCounts.length, 1);
  else assert.deepEqual(live.buttonCounts, [19, 19]);
  assert.equal(live.processes.length, desktopShell ? 0 : 1);
  if (!desktopShell) {
    assert.equal(live.processes[0].id, brushMode ? "brush" : "calc");
    assert.equal(live.processes[0].windowCount, brushMode ? 1 : 2);
  }
  assert.equal(live.keyObservationsUnavailable, 0);
  if (desktopInputAcceptance) {
    assert.ok(live.pointerBatches > 0);
    assert.ok(live.wheelBatches > 0);
    assert.equal(child.catalog.inputAcceptance.classification, "synthetic-sdl-to-real-controls");
    assert.deepEqual(child.catalog.inputAcceptance.displays, [
      ["0", "0"],
      ["7", "0"],
      ["7", "8"],
      ["7", "89"],
    ]);
    assert.equal(
      child.catalog.inputAcceptance.focusLossRelease,
      "physical-state-release-under-current-host-epoch-no-activation",
    );
    assert.equal(
      child.catalog.inputAcceptance.geometryLossRelease,
      "physical-state-release-under-current-host-epoch-no-activation",
    );
    assert.equal(
      child.catalog.inputAcceptance.staleProtocolBatchCoverage,
      "pure-coordinator-tests-only",
    );
    assert.equal(
      child.catalog.inputAcceptance.wheel,
      "delivered-to-router-unhandled-by-calculator-no-scrolling-claim",
    );
  } else assert.equal(child.catalog.inputAcceptance, null);
  if (brushMode) {
    const brush = child.catalog.brushAcceptance;
    assert.equal(brush.mode, brushMode);
    assert.equal(brush.pointerClassification, brushMode === "draw" ? "synthetic-router" : "none");
    assert.ok(brush.canvasCount >= 2);
    if (brushMode === "draw") {
      assert.notEqual(brush.beforeCanvasPngSha256, brush.canvasPngSha256);
      assert.equal(brush.routeResults.length, 3);
    } else assert.equal(brush.routeResults.length, 0);
    assert.ok(brush.inode);
    assert.equal(brush.path, "/Home/Library/Brush/Drafts/Draft");
    assert.equal(brush.recordType, "image");
    assert.ok(brush.bodySha256);
    assert.equal(brush.bodyPngSha256, brush.canvasPngSha256);
  } else assert.equal(child.catalog.brushAcceptance, null);
  assert.equal(live.failed, false);
  assert.equal(live.disposed, false);
  assert.ok(live.peakCanvasKitBytes <= child.memory.maximumCanvasKitBytes);
  assert.equal(final.windows, 0);
  assert.equal(final.roots, 0);
  assert.deepEqual(final.buttonCounts, []);
  assert.deepEqual(final.processes, []);
  assert.equal(final.currentCanvasKitBytes, 0);
  assert.equal(final.pendingSnapshotBytes, 0);
  assert.equal(final.queuedEvents, 0);
  assert.equal(final.retainedInputBatches, 0);
  assert.equal(final.surfaceFrames, 0);
  assert.equal(final.terminalGenerationCount, 0);
  assert.equal(final.runtimeScheduled, 0);
  assert.equal(final.lateCleanupFailures, 0);
  assert.equal(final.failed, false);
  assert.equal(final.disposed, true);
  assert.equal(child.session.helloReceived, true);
  assert.equal(child.session.helloAckSent, true);
  assert.ok(child.session.heartbeat >= 1);
  assert.ok(child.session.schedulerAdvanceCalls >= 1);
  assert.equal(child.session.physicalKeyboardDelivery, "unavailable");
  assert.equal(child.cleanupComplete, true);
  assert.deepEqual(child.cleanupErrors, []);
  assert.deepEqual(slotsAfter, slotsBefore);

  const sourceHashes = {
    desktopEntrySourceSha256: sha256(
      await readFile(resolve(import.meta.dir, "helper-phase2-desktop-child.ts")),
    ),
    desktopEntryOwnershipSourceSha256: sha256(
      await readFile(resolve(import.meta.dir, "native-desktop-entry-ownership.ts")),
    ),
    nativeDesktopCatalogChildSourceSha256: sha256(
      await readFile(resolve(import.meta.dir, "native-desktop-catalog-child.ts")),
    ),
    nativeDesktopInputAcceptanceSourceSha256: sha256(
      await readFile(resolve(import.meta.dir, "native-desktop-input-acceptance.ts")),
    ),
  };
  assert.equal(sourceHashes.desktopEntrySourceSha256, packaged.inputs.desktopEntrySourceSha256);
  assert.equal(
    sourceHashes.desktopEntryOwnershipSourceSha256,
    packaged.inputs.desktopEntryOwnershipSourceSha256,
  );
  assert.equal(
    sourceHashes.nativeDesktopCatalogChildSourceSha256,
    packaged.inputs.nativeDesktopCatalogChildSourceSha256,
  );
  assert.equal(
    sourceHashes.nativeDesktopInputAcceptanceSourceSha256,
    packaged.inputs.nativeDesktopInputAcceptanceSourceSha256,
  );

  evidence = {
    schema: 1,
    classification: desktopShell
      ? "native-desktop-shell-boot-pass"
      : brushMode
        ? "partial-native-brush-sdl-pass"
        : "partial-native-catalog-desktop-sdl-pass",
    inputAcceptance: desktopInputAcceptance
      ? "synthetic-sdl"
      : brushMode === "draw"
        ? "synthetic-router"
        : "not-requested",
    launchMode: "direct-bundle-main-executable",
    watchdogMilliseconds: lifetimeMilliseconds,
    helperPid: scenario.helperPid,
    childPid: scenario.childPid,
    exitCode,
    result,
    child,
    provenance: {
      selectedBundleMutatedDuringProbe: false,
      packageEvidencePath,
      packageRecordSha256: packageSelection.packageRecordSha256,
      packageSelection: packageSelection.selection,
      bundle,
      packagedOutputCount: packaged.catalogBuild.outputs.length,
      bundledBinaryHashes,
      sourceHashes,
      ...(brushMode ? { fixtureSidecarPath, brushVfsRoot } : {}),
      ...(desktopShell ? { fixtureSidecarPath, shellVfsRoot } : {}),
    },
    nativeSurfaceBitmap: {
      path: capturePath,
      bytes: capture.byteLength,
      sha256: sha256(capture),
      classification: "SDL-window-surface-bitmap-not-window-server-screenshot",
      visualInspectionRequired: true,
    },
    cleanup: {
      slotsBefore,
      slotsAfter,
      helperGone: true,
      childGone: true,
      stdoutNaturalEof: true,
      stderrNaturalEof: true,
    },
    exclusions: [
      "No physical pointer, key, live-resize, IME, accessibility, or VoiceOver proof",
      "No window-server screenshot claim",
      desktopShell
        ? "Shell probe covers boot, resize, and shutdown; app interaction is covered by the CPU shell/router test"
        : brushMode
          ? "Brush uses a private synthetic shared-router stroke; it is not physical input proof"
          : "Two Calculator instances are a real catalog/runtime acceptance fixture, not full application capability coverage",
    ],
  };
  await bounded(
    scenario,
    writeFile(probeEvidencePath, `${JSON.stringify(evidence, null, 2)}\n`),
    "probe evidence write",
    true,
  );
  scenario.cleaned = true;
} catch (error) {
  failure = error;
  await persistHandoff({
    stage: "failed",
    failure: String(error?.stack ?? error),
    childPid: scenario.childPid,
  }).catch(() => {});
} finally {
  try {
    await cleanup();
  } catch (cleanupError) {
    failure = failure
      ? new AggregateError([failure, cleanupError], "Desktop probe and cleanup failed")
      : cleanupError;
  }
}

if (failure) throw failure;
console.log(JSON.stringify(evidence, null, 2));
