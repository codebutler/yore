#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { Engine } from "../../apps/calc/engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "../../apps/calc/view.ts";
import { Window } from "../../sdk/gui/internal/widgets/window.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
  WINDOW_TYPOGRAPHY,
} from "../../sdk/platform/font-assets.ts";
import { SkiaWidgetRenderer } from "../../sdk/platform/renderer/skia-renderer.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { UiEnvironment } from "../../sdk/platform/ui-environment.ts";
import { UiKeyboard } from "../../sdk/platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../sdk/platform/ui-scheduler.ts";
import initCanvasKit from "../../vendor/canvaskit/canvaskit.cjs";
import { CalcFrameQueue } from "./calc-frame-queue.mjs";
import { SingleWindowPolicy } from "../renderer/single-window-policy.ts";
import { z } from "zod";
import { openPhase2PatternTransport } from "./helper-phase2-transport.mjs";
/** @import {CanvasKit} from "../../vendor/canvaskit/canvaskit.cjs" */
/** @import {SkiaTarget, SkiaTree} from "../../sdk/platform/renderer/skia-renderer.ts" */
/** @typedef {ReturnType<typeof allocateFrame>} Frame */
/** @typedef {ReturnType<ReturnType<typeof openPhase2PatternTransport>["poll"]>[number]} Phase2Event */
/** @typedef {Extract<Phase2Event,{type:"surface-offer"}>} SurfaceOffer */
/** @typedef {Omit<{-readonly [K in keyof SkiaTarget]:SkiaTarget[K]},"environment"> & {environment:{metrics:ReturnType<typeof metrics>,typography:typeof WINDOW_TYPOGRAPHY}}} CalcTarget */

function currentTransport() {
  if (!transport) throw new Error("Native Calc transport is not initialized");
  return transport;
}
function currentKit() {
  if (!kit) throw new Error("Native Calc kit is not initialized");
  return kit;
}
function currentRoot() {
  if (!root) throw new Error("Native Calc root is not initialized");
  return root;
}
function currentTree() {
  if (!tree) throw new Error("Native Calc tree is not initialized");
  return tree;
}
function currentTarget() {
  if (!target) throw new Error("Native Calc target is not initialized");
  return target;
}
function currentScheduler() {
  if (!scheduler) throw new Error("Native Calc scheduler is not initialized");
  return scheduler;
}
function currentRenderer() {
  if (!renderer) throw new Error("Native Calc renderer is not initialized");
  return renderer;
}
function currentActiveFrame() {
  if (!activeFrame) throw new Error("Native Calc activeFrame is not initialized");
  return activeFrame;
}

/** @type {{done:boolean,helloAckSent:boolean,pendingOffer:({generation:bigint,failed:true,frame:null}|{generation:bigint,failed:false,frame:Frame})|null,runError:unknown}} */
const lifecycle = { done: false, helloAckSent: false, pendingOffer: null, runError: undefined };

/** @param {unknown} error */
function describeNativeError(error) {
  const stack =
    typeof error === "object" && error !== null && "stack" in error ? error.stack : undefined;
  return String(stack ?? error);
}

function isDone() {
  return lifecycle.done;
}
/** @param {unknown} error */
function nativeErrorCode(error) {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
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
assert.equal(typeof window, "undefined");
assert.equal(typeof document, "undefined");

const startedAt = performance.now();
const resources = resolve(import.meta.dir, "..");
const canvasKitDirectory = resolve(resources, "canvaskit");
const assetDirectory = resolve(resources, "assets");
const manifest = z
  .object({
    version: z.string(),
    sourceCommit: z.string(),
    sha256: z.record(z.string(), z.string()),
  })
  .parse(JSON.parse(await readFile(resolve(canvasKitDirectory, "manifest.json"), "utf8")));
assert.equal(manifest.version, "0.42.0");
/** @param {Uint8Array} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
for (const name of ["canvaskit.wasm"]) {
  assert.equal(
    sha256(await readFile(resolve(canvasKitDirectory, name))),
    manifest.sha256[name],
    `CanvasKit artifact hash mismatch: ${name}`,
  );
}

const maximumCanvasKitBytes = 2 * 16 * 1024 * 1024;
const injectSecondAllocationFailure = process.env.YORE_NATIVE_CALC_ALLOC_FAIL_GENERATION === "2";
let allocationFailureInjected = false;
let canvasKitBytes = 0;
let peakCanvasKitBytes = 0;
let pendingSnapshotBytes = 0;
let peakPendingSnapshotBytes = 0;
/** @type {ReturnType<typeof openPhase2PatternTransport> | undefined} */
let transport;
/** @type {CanvasKit | undefined} */
let kit;
/** @type {SkiaText | undefined} */
let text;
/** @type {ManualUiScheduler | undefined} */
let scheduler;
/** @type {UiKeyboard | undefined} */
let keyboard;
/** @type {SkiaWidgetRenderer | undefined} */
let renderer;
/** @type {Window | undefined} */
let root;
/** @type {SkiaTree | undefined} */
let tree;
/** @type {Engine | undefined} */
let engine;
/** @type {UiEnvironment | undefined} */
let environment;
/** @type {SingleWindowPolicy | undefined} */
let policy;
/** @type {CalcTarget | undefined} */
let target;
/** @type {Frame | undefined} */
let activeFrame;
/** @type {Map<bigint, Frame>} */
const frames = new Map();
/** @type {Set<bigint>} */
const retiring = new Set();
/** @type {Map<bigint,bigint>} */
const nextFrameSequence = new Map();
const frameQueue = new CalcFrameQueue();
let helloReceived = false;
let classification = "child-error";
let heartbeat = 0n;
let nextHeartbeatAt = Number.POSITIVE_INFINITY;
let previousHeartbeatAt = 0;
let maximumHeartbeatGapMilliseconds = 0;
let startupHeartbeatGapMilliseconds = 0;
let maximumSteadyHeartbeatGapMilliseconds = 0;
let schedulerAdvanceCalls = 0;
let schedulerAdvancedMilliseconds = 0;
let dirtyInvalidations = 0;
let renderAttempts = 0;
let acceptedFrames = 0;
let backpressureAttempts = 0;
let frameReleases = 0;
let retireRequests = 0;
let retirements = 0;
let surfaceOffers = 0;
let surfaceAccepts = 0;
let surfaceRejections = 0;
let resizeActivations = 0;
/** @type {number | null} */
let pendingShutdownReason = null;
let shutdownDrainPolls = 0;
let buttonCount = 0;
let maximumCopyNanoseconds = 0n;
let idleWindowStartedAt = 0;
/** @type {ReturnType<typeof process.cpuUsage> | null} */
let idleWindowCpuStart = null;
let idleWindowMilliseconds = 0;
let idleWindowCpuRatio = 0;
let idleWindowRenderAttemptsStart = 0;
let idleWindowAcceptedFramesStart = 0;
let idleWindowRenderGrowth = 0;
let idleWindowSubmitGrowth = 0;
let idleWindowComplete = false;
/** @type {bigint | null} */
let idleWindowGeneration = null;
let idleWindowSurfaceLiveThroughout = false;
let fixtureInvalidationsReceived = 0;
let cleanupComplete = false;
/** @type {Error[]} */
const cleanupErrors = [];

function invalidate() {
  dirtyInvalidations++;
  frameQueue.invalidate();
}

/** @param {Frame} frame */
function metrics(frame) {
  return {
    viewportWidth: frame.logicalWidth,
    viewportHeight: frame.logicalHeight,
    containingWidth: frame.logicalWidth,
    containingHeight: frame.logicalHeight,
    fontSize: 14,
    characterWidth: 7,
    safeArea: { top: 0, left: 0, right: 0, bottom: 0 },
  };
}

/** @param {SurfaceOffer} offer */
function allocateFrame(offer) {
  const pixelBytes = offer.rowBytes * offer.height;
  assert.ok(Number.isSafeInteger(pixelBytes) && pixelBytes > 0);
  assert.ok(offer.rowBytes >= offer.width * 4);
  if (canvasKitBytes + pixelBytes > maximumCanvasKitBytes)
    throw new Error("CanvasKit old/new surface allocation cap exceeded");
  const pixels = currentKit().Malloc(Uint8Array, pixelBytes);
  const surface = currentKit().MakeRasterDirectSurface(
    {
      width: offer.width,
      height: offer.height,
      colorType: currentKit().ColorType.BGRA_8888,
      alphaType: currentKit().AlphaType.Premul,
      colorSpace: currentKit().ColorSpace.SRGB,
    },
    pixels,
    offer.rowBytes,
  );
  if (!surface) {
    currentKit().Free(pixels);
    throw new Error("CanvasKit BGRA raster-direct surface allocation failed");
  }
  canvasKitBytes += pixelBytes;
  peakCanvasKitBytes = Math.max(peakCanvasKitBytes, canvasKitBytes);
  return {
    generation: offer.generation,
    width: offer.width,
    height: offer.height,
    rowBytes: offer.rowBytes,
    pixelBytes,
    scale: offer.scale,
    logicalWidth: offer.width / offer.scale,
    logicalHeight: offer.height / offer.scale,
    pixels,
    surface,
    disposed: false,
  };
}

/** @param {Frame | null | undefined} frame */
function releaseFrame(frame) {
  if (!frame || frame.disposed) return;
  frame.disposed = true;
  frame.surface.dispose();
  currentKit().Free(frame.pixels);
  canvasKitBytes -= frame.pixelBytes;
}

/** @param {Frame} frame */
async function initializeUi(frame) {
  const fontFaces = Object.fromEntries(
    await Promise.all(
      Object.values(CORE_FONT_FACES).map(
        /** @returns {Promise<[string,ArrayBuffer]>} */ async (asset) => [
          asset.id,
          new Uint8Array(await readFile(resolve(assetDirectory, asset.path))).buffer,
        ],
      ),
    ),
  );
  const fonts = {
    faces: fontFaces,
    stacks: Object.fromEntries(
      Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map(({ id }) => id)]),
    ),
  };
  requireNativeFontRoles(fonts, ["ui", "mono", "display"]);
  const initializedText = new SkiaText(currentKit(), fonts);
  text = initializedText;
  scheduler = new ManualUiScheduler();
  const initializedKeyboard = new UiKeyboard();
  keyboard = initializedKeyboard;
  renderer = new SkiaWidgetRenderer();
  root = new Window({ frame: CALC_FRAME_OPTIONS });
  const palette = themePalette("light", "blue");
  target = {
    kit: currentKit(),
    surface: frame.surface,
    text,
    palette,
    colorScheme: "light",
    clock: scheduler,
    reducedMotion: true,
    scale: frame.scale,
    left: 16,
    top: 16,
    invalidate,
    environment: { metrics: metrics(frame), typography: WINDOW_TYPOGRAPHY },
  };
  environment = new UiEnvironment(
    {
      geometry: {
        read: () => ({
          width: currentActiveFrame().logicalWidth,
          height: currentActiveFrame().logicalHeight,
          scale: currentActiveFrame().scale,
        }),
        subscribe: () => () => {},
      },
      preferences: {
        read: () => ({ palette, colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      scheduler,
      keyboard,
      assets: {
        read: async (path, signal) =>
          new Uint8Array(await readFile(resolve(assetDirectory, path), { signal })),
      },
      fonts: {
        // oxlint-disable-next-line typescript/require-await -- Already-loaded font validation must return a Promise and preserve rejected failure delivery.
        ready: async (roles) => {
          requireNativeFontRoles(fonts, roles);
        },
      },
      links: {
        open() {
          throw new Error("The native Calculator fixture has no link opener");
        },
      },
    },
    (widget, owner) => widgetKernel(widget).mount(currentRenderer(), currentTarget(), owner),
    () => {
      currentScheduler().dispose();
      initializedKeyboard.dispose();
      initializedText.dispose();
    },
  );
  await environment.services.fonts.ready(["ui", "mono", "display"]);
  environment.mount(root);
  policy = new SingleWindowPolicy(root);
  policy.restore();
  engine = new Engine();
  mountCalc(root, engine);
  windowSystem(currentRoot()).selectInputLead(true);
  currentRoot().flush();
  tree = currentRenderer().tree(windowSystem(currentRoot()).frameId());
  currentTree().scene.walk((node) => {
    if (node.kind === "button") buttonCount++;
  });
  assert.equal(buttonCount, 19, "The unchanged production Calculator tree must contain 19 buttons");
  invalidate();
}

/** @param {bigint | undefined} generation */
function discardPendingCommit(generation) {
  const discarded = frameQueue.discardPendingGeneration(generation);
  if (!discarded) return;
  pendingSnapshotBytes -= discarded.pixels.byteLength;
}

function submitPendingCommit() {
  const pendingCommit = frameQueue.pendingCommit;
  if (!pendingCommit) return;
  if (retiring.has(pendingCommit.generation)) {
    discardPendingCommit(pendingCommit.generation);
    return;
  }
  const frame = frames.get(pendingCommit.generation);
  assert.ok(frame && !frame.disposed);
  const result = currentTransport().commitBgraFrame(
    pendingCommit.generation,
    pendingCommit.sequence,
    pendingCommit.pixels,
    frame.width,
    frame.height,
    frame.rowBytes,
  );
  if (!result.accepted) {
    assert.equal(result.reason, "backpressured");
    backpressureAttempts++;
    return;
  }
  maximumCopyNanoseconds =
    result.copyNanoseconds > maximumCopyNanoseconds
      ? result.copyNanoseconds
      : maximumCopyNanoseconds;
  frameQueue.acceptPending(pendingCommit);
  pendingSnapshotBytes -= pendingCommit.pixels.byteLength;
  acceptedFrames++;
}

function renderDirtyFrame() {
  if (!activeFrame || retiring.has(currentActiveFrame().generation)) return;
  const renderTicket = frameQueue.beginRender(currentActiveFrame().generation);
  if (!renderTicket) return;
  renderAttempts++;
  let renderCompleted = false;
  try {
    currentRoot().flush();
    currentTree().flush();
    const before = currentActiveFrame().pixels.toTypedArray();
    const [red, green, blue] = currentTarget().palette.background.rgb;
    for (let y = 0; y < currentActiveFrame().height; y++) {
      const row = y * currentActiveFrame().rowBytes;
      for (let x = 0; x < currentActiveFrame().width; x++) {
        const pixel = row + x * 4;
        before[pixel] = blue;
        before[pixel + 1] = green;
        before[pixel + 2] = red;
        before[pixel + 3] = 0xff;
      }
      before.fill(0, row + currentActiveFrame().width * 4, row + currentActiveFrame().rowBytes);
    }
    currentRenderer().draw(currentTree());
    const current = currentActiveFrame().pixels.toTypedArray();
    assert.equal(current.byteLength, currentActiveFrame().pixelBytes);
    const snapshot = new Uint8Array(current.byteLength);
    snapshot.set(current);
    const sequence = nextFrameSequence.get(currentActiveFrame().generation) ?? 1n;
    nextFrameSequence.set(currentActiveFrame().generation, sequence + 1n);
    frameQueue.finishRender(renderTicket, {
      generation: currentActiveFrame().generation,
      sequence,
      pixels: snapshot,
    });
    renderCompleted = true;
    pendingSnapshotBytes += snapshot.byteLength;
    peakPendingSnapshotBytes = Math.max(peakPendingSnapshotBytes, pendingSnapshotBytes);
  } finally {
    if (!renderCompleted) frameQueue.cancelRender(renderTicket);
  }
  submitPendingCommit();
}

/** @param {bigint} generation */
function startLiveIdle(generation) {
  assert.equal(injectSecondAllocationFailure, false);
  assert.equal(idleWindowCpuStart, null);
  assert.equal(idleWindowComplete, false);
  assert.ok(acceptedFrames >= 2);
  assert.equal(frameQueue.idle, true);
  assert.equal(lifecycle.pendingOffer, null);
  assert.equal(currentActiveFrame().generation, generation);
  assert.equal(retiring.has(generation), false);
  assert.equal(frames.get(generation)?.disposed, false);
  idleWindowStartedAt = performance.now();
  idleWindowCpuStart = process.cpuUsage();
  idleWindowRenderAttemptsStart = renderAttempts;
  idleWindowAcceptedFramesStart = acceptedFrames;
  idleWindowGeneration = generation;
}

/** @param {bigint} generation */
function finishLiveIdleAndInvalidate(generation) {
  assert.ok(idleWindowCpuStart);
  assert.equal(idleWindowComplete, false);
  assert.equal(generation, idleWindowGeneration);
  assert.equal(frameQueue.idle, true, "Clean-idle interval acquired dirty or pending work");
  assert.equal(lifecycle.pendingOffer, null, "Clean-idle interval acquired a surface offer");
  assert.equal(currentActiveFrame().generation, generation);
  assert.equal(retiring.has(generation), false);
  assert.equal(frames.get(generation)?.disposed, false);
  idleWindowMilliseconds = performance.now() - idleWindowStartedAt;
  const cpu = process.cpuUsage(idleWindowCpuStart);
  idleWindowCpuRatio =
    idleWindowMilliseconds > 0 ? (cpu.user + cpu.system) / (idleWindowMilliseconds * 1000) : 0;
  idleWindowRenderGrowth = renderAttempts - idleWindowRenderAttemptsStart;
  idleWindowSubmitGrowth = acceptedFrames - idleWindowAcceptedFramesStart;
  assert.equal(idleWindowRenderGrowth, 0);
  assert.equal(idleWindowSubmitGrowth, 0);
  idleWindowCpuStart = null;
  idleWindowComplete = true;
  idleWindowSurfaceLiveThroughout = true;
  fixtureInvalidationsReceived++;
  invalidate();
}

/** @param {Frame} frame */
async function activateOffer(frame) {
  const accepted = currentTransport().acceptSurface(frame.generation);
  if (!accepted.accepted) {
    assert.equal(accepted.reason, "backpressured");
    return false;
  }
  surfaceAccepts++;
  frames.set(frame.generation, frame);
  const previous = activeFrame;
  activeFrame = frame;
  if (!environment) await initializeUi(frame);
  else {
    if (previous) discardPendingCommit(previous.generation);
    currentTarget().surface = frame.surface;
    currentTarget().scale = frame.scale;
    currentTarget().environment.metrics = metrics(frame);
    resizeActivations++;
    invalidate();
  }
  return true;
}

async function servicePendingOffer() {
  if (!lifecycle.pendingOffer) return;
  if (lifecycle.pendingOffer.failed) {
    const rejected = currentTransport().rejectSurface(lifecycle.pendingOffer.generation);
    if (!rejected.rejected) return;
    surfaceRejections++;
    lifecycle.pendingOffer = null;
    return;
  }
  if (await activateOffer(lifecycle.pendingOffer.frame)) lifecycle.pendingOffer = null;
}

/** @param {Phase2Event} event */
async function handleEvent(event) {
  if (event.type === "hello") {
    assert.equal(helloReceived, false);
    helloReceived = true;
    currentTransport().sendHelloAck();
    lifecycle.helloAckSent = true;
    nextHeartbeatAt = performance.now();
    previousHeartbeatAt = nextHeartbeatAt;
    return;
  }
  if (event.type === "surface-offer") {
    surfaceOffers++;
    assert.equal(lifecycle.pendingOffer, null);
    try {
      if (injectSecondAllocationFailure && event.generation === 2n) {
        allocationFailureInjected = true;
        throw new Error("Injected second-generation CanvasKit allocation failure");
      }
      lifecycle.pendingOffer = {
        generation: event.generation,
        frame: allocateFrame(event),
        failed: false,
      };
    } catch (error) {
      lifecycle.pendingOffer = { generation: event.generation, frame: null, failed: true };
      if (!activeFrame) throw error;
    }
    await servicePendingOffer();
    return;
  }
  if (event.type === "frame-release") {
    frameReleases++;
    submitPendingCommit();
    return;
  }
  if (event.type === "fixture-idle-begin") {
    startLiveIdle(event.generation);
    return;
  }
  if (event.type === "fixture-invalidate") {
    finishLiveIdleAndInvalidate(event.generation);
    return;
  }
  if (event.type === "retire-request") {
    retireRequests++;
    retiring.add(event.generation);
    discardPendingCommit(event.generation);
    return;
  }
  if (event.type === "surface-retire") {
    retirements++;
    retiring.add(event.generation);
    discardPendingCommit(event.generation);
    const frame = frames.get(event.generation);
    releaseFrame(frame);
    frames.delete(event.generation);
    return;
  }
  if (event.type === "surface-rejected")
    throw new Error(`Native helper rejected surface ${String(event.generation)}: ${event.reason}`);
  if (event.type === "shutdown-request") {
    assert.equal(pendingShutdownReason, null);
    pendingShutdownReason = event.reason;
    return;
  }
  if (event.type === "eof") {
    classification = "parent-eof";
    lifecycle.done = true;
    return;
  }
  throw new Error(`Unexpected native Calc event ${event.type}`);
}

function finishShutdownWhenDrained() {
  if (pendingShutdownReason === null || lifecycle.done) return;
  shutdownDrainPolls++;
  const status = currentTransport().status();
  if (frames.size !== 0 || status.mappedGenerations !== 0 || status.mappedBytes !== 0n) return;
  currentTransport().sendShutdownAck(heartbeat);
  classification = "graceful-calc-shutdown";
  lifecycle.done = true;
}

/** @param {Record<string,unknown>} [extra] */
async function writeEvidence(extra = {}) {
  const evidence = {
    schema: 1,
    classification,
    pid: process.pid,
    parentPid: process.ppid,
    elapsedMilliseconds: Math.round(performance.now() - startedAt),
    canvasKit: {
      version: manifest.version,
      sourceCommit: manifest.sourceCommit,
      wasmSha256: manifest.sha256["canvaskit.wasm"],
      surface: "BGRA_8888/Premul/SRGB raster-direct",
    },
    calculator: {
      mount: "apps/calc/view.ts mountCalc (unchanged production tree)",
      buttonCount,
      display: engine?.display.get() ?? null,
      fontRoles: ["ui", "mono", "display"],
    },
    session: {
      helloReceived,
      helloAckSent: lifecycle.helloAckSent,
      heartbeat: Number(heartbeat),
      maximumHeartbeatGapMilliseconds,
      startupHeartbeatGapMilliseconds,
      maximumSteadyHeartbeatGapMilliseconds,
      schedulerAdvanceCalls,
      schedulerAdvancedMilliseconds,
      dirtyInvalidations,
      renderAttempts,
      acceptedFrames,
      backpressureAttempts,
      frameReleases,
      surfaceOffers,
      surfaceAccepts,
      surfaceRejections,
      allocationFailureInjected,
      resizeActivations,
      retireRequests,
      retirements,
      maximumCopyNanoseconds: maximumCopyNanoseconds.toString(),
      idleWindowMilliseconds,
      idleWindowCpuRatio,
      idleWindowRenderGrowth,
      idleWindowSubmitGrowth,
      idleWindowComplete,
      idleWindowSurfaceLiveThroughout,
      fixtureInvalidationsReceived,
      shutdownDrainPolls,
    },
    memory: {
      maximumCanvasKitBytes,
      currentCanvasKitBytes: canvasKitBytes,
      peakCanvasKitBytes,
      currentPendingSnapshotBytes: pendingSnapshotBytes,
      peakPendingSnapshotBytes,
    },
    cleanupComplete,
    cleanupErrors: cleanupErrors.map(String),
    ...extra,
  };
  await mkdir(dirname(options.evidence), { recursive: true });
  const temporary = `${options.evidence}.tmp-${String(process.pid)}`;
  await writeFile(temporary, `${JSON.stringify(evidence, null, 2)}\n`);
  await rename(temporary, options.evidence);
}

try {
  const require = createRequire(import.meta.url);
  transport = openPhase2PatternTransport(require(options.addon));
  kit = await initCanvasKit({ locateFile: (name) => resolve(canvasKitDirectory, name) });
  const deadline = startedAt + 12_000;
  let lastSchedulerAt = performance.now();
  while (!isDone() && performance.now() < deadline) {
    for (const event of currentTransport().poll()) await handleEvent(event);
    if (lifecycle.pendingOffer) await servicePendingOffer();
    finishShutdownWhenDrained();
    const now = performance.now();
    if (scheduler) {
      const elapsed = Math.min(250, Math.max(0, now - lastSchedulerAt));
      currentScheduler().advance(elapsed);
      schedulerAdvanceCalls++;
      schedulerAdvancedMilliseconds += elapsed;
    }
    lastSchedulerAt = now;
    submitPendingCommit();
    renderDirtyFrame();
    if (!isDone() && lifecycle.helloAckSent && now >= nextHeartbeatAt) {
      if (heartbeat > 0n) {
        const gap = now - previousHeartbeatAt;
        maximumHeartbeatGapMilliseconds = Math.max(maximumHeartbeatGapMilliseconds, gap);
        if (heartbeat === 1n) startupHeartbeatGapMilliseconds = gap;
        else
          maximumSteadyHeartbeatGapMilliseconds = Math.max(
            maximumSteadyHeartbeatGapMilliseconds,
            gap,
          );
      }
      heartbeat++;
      previousHeartbeatAt = now;
      currentTransport().sendHeartbeat(heartbeat, BigInt(Math.round(now * 1_000_000)));
      nextHeartbeatAt += 20;
    }
    if (!isDone()) await Bun.sleep(2);
  }
  if (!isDone()) throw new Error("Native Calculator child deadline expired");
} catch (error) {
  lifecycle.runError = error;
} finally {
  /** @param {string} name
   * @param {()=>unknown} operation */
  const cleanup = (name, operation) => {
    try {
      operation();
    } catch (error) {
      cleanupErrors.push(new Error(`${name} cleanup failed`, { cause: error }));
    }
  };
  discardPendingCommit(frameQueue.pendingCommit?.generation);
  if (lifecycle.pendingOffer?.frame) releaseFrame(lifecycle.pendingOffer.frame);
  lifecycle.pendingOffer = null;
  cleanup("window policy", () => policy?.dispose());
  const teardown = { environmentDisposed: false };
  const initializedEnvironment = environment;
  if (initializedEnvironment) {
    cleanup("UI environment", () => {
      initializedEnvironment.dispose();
      teardown.environmentDisposed = true;
    });
  }
  if (!teardown.environmentDisposed) {
    cleanup("UI scheduler", () => scheduler?.dispose());
    cleanup("UI keyboard", () => keyboard?.dispose());
    cleanup("Skia text", () => text?.dispose());
  }
  for (const frame of frames.values())
    cleanup("CanvasKit frame", () => {
      releaseFrame(frame);
    });
  frames.clear();
  cleanup("native transport", () => transport?.dispose());
  cleanupComplete =
    canvasKitBytes === 0 && pendingSnapshotBytes === 0 && cleanupErrors.length === 0;
  if (lifecycle.runError) classification = "child-error";
  await writeEvidence(
    lifecycle.runError
      ? {
          errorCode: nativeErrorCode(lifecycle.runError) ?? null,
          errorMessage: describeNativeError(lifecycle.runError),
        }
      : {},
  );
}

if (options.terminalHoldMilliseconds > 0) await Bun.sleep(options.terminalHoldMilliseconds);
if (lifecycle.runError && cleanupErrors.length)
  throw new AggregateError(
    [lifecycle.runError, ...cleanupErrors],
    "Calc failed and cleanup also failed",
  );
if (lifecycle.runError) {
  // oxlint-disable-next-line typescript/only-throw-error -- Preserve the exact originally caught native failure value.
  throw lifecycle.runError;
}
if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "Calc cleanup failed");
