#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
} from "../../sdk/platform/font-assets.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import type { UiEnvironmentServices } from "../../sdk/platform/ui-environment.ts";
import { UiKeyboard } from "../../sdk/platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../sdk/platform/ui-scheduler.ts";
import initCanvasKit from "../../vendor/canvaskit/canvaskit.cjs";
import {
  NativeDesktopCatalogChild,
  type NativeDesktopCatalogEvent,
  type NativeDesktopCatalogTransport,
  type NativeDesktopSurfaceOffer,
} from "./native-desktop-catalog-child.ts";
import {
  NATIVE_DESKTOP_ACCEPTANCE_POINTS,
  appendNativeDesktopDisplayState,
  catalogFixtureCheckpointForDisplays,
  inspectNativeDesktopCalcAcceptance,
  inspectNativeDesktopCalcDisplays,
  verifyNativeDesktopInputAcceptance,
  type NativeDesktopCalcAcceptanceState,
} from "./native-desktop-input-acceptance.ts";
import {
  acquireNativeDesktopFrame,
  completeNativeDesktopEntry,
  disposeNativeDesktopServices,
} from "./native-desktop-entry-ownership.ts";

interface NativeDesktopSessionTransport extends NativeDesktopCatalogTransport {
  poll(): readonly unknown[];
  sendHelloAck(): void;
  sendHeartbeat(counter: bigint, monotonicNanoseconds: bigint): void;
  enableNativeInputObservations(): void;
  commitCatalogFixtureCheckpoint(
    stage: 1 | 2 | 4,
    semanticState: 1 | 2 | 3,
    generation: bigint,
    geometryRevision: bigint,
    sequence: bigint,
  ): Readonly<{ accepted: boolean; reason?: "backpressured" }>;
  sendShutdownAck(heartbeat: bigint): void;
  status(): Readonly<{
    mappedBytes: bigint;
    mappedGenerations: number;
    pendingCommits: number;
    queuedFrames: number;
  }>;
  dispose(): void;
}

interface ChildOptions {
  addon: string;
  evidence: string;
  terminalHoldMilliseconds: number;
}

const options: ChildOptions = { addon: "", evidence: "", terminalHoldMilliseconds: 0 };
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
assert.equal(typeof window, "undefined");
assert.equal(typeof document, "undefined");

const startedAt = performance.now();
const resources = resolve(import.meta.dir, "..");
const canvasKitDirectory = resolve(resources, "canvaskit");
const assetDirectory = resolve(resources, "assets");
const maximumCanvasKitBytes = 96 * 1024 * 1024;
const maximumSnapshotBytes = 48 * 1024 * 1024;
const desktopInputAcceptance = process.env.YORE_NATIVE_HELPER_PHASE2_DESKTOP_INPUT === "1";
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const catalogEventTypes = new Set([
  "surface-offer",
  "frame-release",
  "retire-request",
  "surface-retire",
  "surface-rejected",
  "shutdown-request",
  "eof",
  "native-input-batch",
]);

function bundleAssetPath(path: string): string {
  if (!path || isAbsolute(path)) throw new Error("Native desktop asset path must be relative");
  const candidate = resolve(assetDirectory, path);
  const fromRoot = relative(assetDirectory, candidate);
  if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot))
    throw new Error("Native desktop asset path escaped the bundle resource root");
  return candidate;
}

function eventType(value: unknown): string {
  if (typeof value !== "object" || value === null || !("type" in value))
    throw new TypeError("Native desktop transport emitted a non-record value");
  const type = (value as { type?: unknown }).type;
  if (typeof type !== "string") throw new TypeError("Native desktop event type is not a string");
  return type;
}

async function writeEvidence(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporary, path);
}

const cleanupErrors: unknown[] = [];
let transport: NativeDesktopSessionTransport | null = null;
let child: NativeDesktopCatalogChild | null = null;
let scheduler: ManualUiScheduler | null = null;
let keyboard: UiKeyboard | null = null;
let text: SkiaText | null = null;
let resourcesTransferred = false;
let helloReceived = false;
let helloAckSent = false;
let heartbeat = 0n;
let nextHeartbeatAt = Number.POSITIVE_INFINITY;
let schedulerAdvanceCalls = 0;
let schedulerAdvancedMilliseconds = 0;
let pollCalls = 0;
let pollBatches = 0;
let admittedEvents = 0;
let shutdownReason: unknown = null;
let liveCompositionEvidence: NativeDesktopCatalogChild["evidence"] | null = null;
let classification = "child-error";
let hasRunError = false;
let runError: unknown;
const inputDisplayHistory: (readonly [string, string])[] = [];
let latestInputAcceptance: NativeDesktopCalcAcceptanceState | null = null;

try {
  const manifest = JSON.parse(
    await readFile(resolve(canvasKitDirectory, "manifest.json"), "utf8"),
  ) as { version: string; sha256: Record<string, string> };
  assert.equal(manifest.version, "0.42.0");
  assert.equal(
    sha256(await readFile(resolve(canvasKitDirectory, "canvaskit.wasm"))),
    manifest.sha256["canvaskit.wasm"],
    "CanvasKit artifact hash mismatch",
  );
  const kit = await initCanvasKit({
    locateFile: (name: string) => resolve(canvasKitDirectory, name),
  });
  const fontFaces = Object.fromEntries(
    await Promise.all(
      Object.values(CORE_FONT_FACES).map(async (asset) => [
        asset.id,
        new Uint8Array(await readFile(bundleAssetPath(asset.path))).buffer,
      ]),
    ),
  );
  const fonts = {
    faces: fontFaces,
    stacks: Object.fromEntries(
      Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map(({ id }) => id)]),
    ),
  };
  requireNativeFontRoles(fonts, ["ui", "mono", "display"]);
  scheduler = new ManualUiScheduler();
  // Native physical keys remain unavailable in this slice. Keep the concrete
  // broker as an explicit owner for registrations rather than translating
  // numeric SDL values into text or semantic keys here.
  keyboard = new UiKeyboard();
  text = new SkiaText(kit, fonts);
  const palette = themePalette("light", "blue");
  const services: Omit<UiEnvironmentServices, "geometry"> = {
    preferences: {
      read: () => ({ palette, colorScheme: "light", reducedMotion: true }),
      subscribe: () => () => {},
    },
    scheduler,
    keyboard,
    assets: {
      read: async (path, signal) =>
        new Uint8Array(await readFile(bundleAssetPath(path), { signal })),
    },
    fonts: { ready: async (roles) => requireNativeFontRoles(fonts, roles) },
  };

  const require = createRequire(import.meta.url);
  const addon = require(options.addon) as {
    openPhase2PatternTransport(): NativeDesktopSessionTransport;
  };
  transport = addon.openPhase2PatternTransport();
  transport.enableNativeInputObservations();
  child = new NativeDesktopCatalogChild({
    kit,
    scheduler,
    transport,
    maximumCanvasKitBytes,
    maximumSnapshotBytes,
    text: {
      ownership: "owned",
      value: text,
      dispose: () => text?.dispose(),
    },
    services: {
      ownership: "owned",
      value: services,
      dispose: () =>
        disposeNativeDesktopServices(
          () => scheduler?.dispose(),
          () => keyboard?.dispose(),
        ),
    },
    allocateSurface: (offer: NativeDesktopSurfaceOffer) => {
      const byteLength = offer.rowBytes * offer.height;
      if (!Number.isSafeInteger(byteLength) || byteLength <= 0)
        throw new Error("Native desktop CanvasKit allocation size overflowed");
      return acquireNativeDesktopFrame({
        allocatePixels: () => kit.Malloc(Uint8Array, byteLength),
        createSurface: (pixels) =>
          kit.MakeRasterDirectSurface(
            {
              width: offer.width,
              height: offer.height,
              colorType: kit.ColorType.BGRA_8888,
              alphaType: kit.AlphaType.Premul,
              colorSpace: kit.ColorSpace.SRGB,
            },
            pixels,
            offer.rowBytes,
          ),
        readPixels: (pixels) => pixels.toTypedArray() as Uint8Array,
        freePixels: (pixels) => kit.Free(pixels),
      });
    },
    fixture: {
      appId: "calc",
      instances: 2,
      arrange: (windows) => {
        windows[0]?.setGeometry({ left: 20, top: 20 });
        windows[1]?.setGeometry({ left: 500, top: 20 });
      },
      checkpoint: desktopInputAcceptance
        ? (windows) =>
            catalogFixtureCheckpointForDisplays(inspectNativeDesktopCalcDisplays(windows))
        : undefined,
    },
  });
  resourcesTransferred = true;

  const deadline = startedAt + 12_000;
  let lastSchedulerAt = performance.now();
  let done = false;
  while (!done && performance.now() < deadline) {
    const rawEvents = transport.poll();
    pollCalls++;
    if (rawEvents.length) pollBatches++;
    const catalogEvents: NativeDesktopCatalogEvent[] = [];
    let shutdownRequested = false;
    let eof = false;
    for (const rawEvent of rawEvents) {
      const type = eventType(rawEvent);
      if (type === "hello") {
        if (helloReceived || rawEvents.length !== 1)
          throw new Error("Native desktop hello ordering is invalid");
        helloReceived = true;
        transport.sendHelloAck();
        helloAckSent = true;
        nextHeartbeatAt = performance.now();
        continue;
      }
      if (!helloAckSent) throw new Error("Native desktop value preceded hello acknowledgement");
      if (type === "fixture-idle-begin" || type === "fixture-invalidate")
        throw new Error("Probe-only idle controls are unavailable to the catalog entry");
      if (!catalogEventTypes.has(type))
        throw new Error(`Unexpected native desktop transport value ${type}`);
      catalogEvents.push(rawEvent as NativeDesktopCatalogEvent);
      admittedEvents++;
      if (type === "shutdown-request") {
        shutdownRequested = true;
        shutdownReason = (rawEvent as { reason?: unknown }).reason ?? null;
      } else if (type === "eof") eof = true;
    }
    if (catalogEvents.length) {
      child.enqueue(catalogEvents);
      await child.drain();
      if (child.failed && !eof)
        throw new Error("Native desktop composition entered terminal failure", {
          cause: child.failure,
        });
    }

    const now = performance.now();
    const elapsed = Math.min(250, Math.max(0, now - lastSchedulerAt));
    child.advance(elapsed);
    schedulerAdvanceCalls++;
    schedulerAdvancedMilliseconds += elapsed;
    lastSchedulerAt = now;
    child.flushPresentation();

    if (desktopInputAcceptance && child.evidence.windows === 2) {
      const inspected = child.inspectAcceptanceInputRoots(
        NATIVE_DESKTOP_ACCEPTANCE_POINTS.map(({ name: point, x, y }) => ({ point, x, y })),
      );
      latestInputAcceptance = inspectNativeDesktopCalcAcceptance(
        inspected.windows,
        inspected.routes,
      );
      appendNativeDesktopDisplayState(inputDisplayHistory, latestInputAcceptance.displays);
    }

    if (!done && helloAckSent && now >= nextHeartbeatAt) {
      heartbeat++;
      transport.sendHeartbeat(heartbeat, BigInt(Math.round(now * 1_000_000)));
      nextHeartbeatAt += 20;
    }
    if (shutdownRequested) {
      const status = transport.status();
      assert.equal(status.mappedGenerations, 0, "Shutdown arrived with mapped generations");
      assert.equal(status.mappedBytes, 0n, "Shutdown arrived with mapped bytes");
      liveCompositionEvidence = child.evidence;
      if (desktopInputAcceptance) {
        assert.ok(latestInputAcceptance, "Native desktop input acceptance was never inspectable");
        verifyNativeDesktopInputAcceptance(inputDisplayHistory);
        assert.ok(
          liveCompositionEvidence.pointerBatches > 0,
          "Native desktop pointer observations never reached the value adapter",
        );
        assert.ok(
          liveCompositionEvidence.wheelBatches > 0,
          "Native desktop wheel observation never reached the value adapter",
        );
      }
      await child.dispose();
      transport.sendShutdownAck(heartbeat);
      classification = "graceful-native-catalog-shutdown";
      done = true;
    } else if (eof) {
      classification = "parent-eof";
      done = true;
    }
    if (!done) await Bun.sleep(2);
  }
  if (!done) throw new Error("Native desktop catalog child deadline expired");
} catch (error) {
  if (!liveCompositionEvidence && child) liveCompositionEvidence = child.evidence;
  hasRunError = true;
  runError = error;
} finally {
  const attempt = async (name: string, operation: () => void | Promise<void>) => {
    try {
      await operation();
    } catch (error) {
      cleanupErrors.push(new Error(`${name} cleanup failed`, { cause: error }));
    }
  };
  if (child) await attempt("catalog composition", () => child!.dispose());
  else if (!resourcesTransferred) {
    await attempt("Skia text", () => text?.dispose());
    await attempt("UI scheduler", () => scheduler?.dispose());
    await attempt("UI keyboard", () => keyboard?.dispose());
  }
  const finalCompositionEvidence = child?.evidence ?? null;
  await attempt("native transport", () => transport?.dispose());
  if (hasRunError) classification = "child-error";
  await writeEvidence(options.evidence, {
    schema: 1,
    classification,
    pid: process.pid,
    parentPid: process.ppid,
    elapsedMilliseconds: Math.round(performance.now() - startedAt),
    catalog: {
      composition: "APPS/createDesktopAppRuntime semantic multi-root",
      acceptanceFixture: { appId: "calc", instances: 2 },
      directCalculatorImport: false,
      live: liveCompositionEvidence,
      final: finalCompositionEvidence,
      inputAcceptance: desktopInputAcceptance
        ? {
            classification: "synthetic-sdl-to-real-controls",
            displays: inputDisplayHistory,
            controls: latestInputAcceptance?.controls ?? [],
            routeReceipts: latestInputAcceptance?.routes ?? [],
            focusLossRelease: "physical-state-release-under-current-host-epoch-no-activation",
            geometryLossRelease: "physical-state-release-under-current-host-epoch-no-activation",
            staleProtocolBatchCoverage: "pure-coordinator-tests-only",
            wheel: "delivered-to-router-unhandled-by-calculator-no-scrolling-claim",
          }
        : null,
    },
    session: {
      helloReceived,
      helloAckSent,
      heartbeat: Number(heartbeat),
      pollCalls,
      pollBatches,
      admittedEvents,
      schedulerAdvanceCalls,
      schedulerAdvancedMilliseconds,
      shutdownReason,
      physicalKeyboardDelivery: "unavailable",
    },
    memory: { maximumCanvasKitBytes, maximumSnapshotBytes },
    cleanupComplete:
      cleanupErrors.length === 0 &&
      finalCompositionEvidence?.currentCanvasKitBytes === 0 &&
      finalCompositionEvidence?.pendingSnapshotBytes === 0,
    cleanupErrors: cleanupErrors.map(String),
    ...(hasRunError
      ? {
          errorCode:
            typeof runError === "object" && runError && "code" in runError
              ? ((runError as { code?: unknown }).code ?? null)
              : null,
          errorMessage: String(
            typeof runError === "object" && runError && "stack" in runError
              ? (runError as { stack?: unknown }).stack
              : runError,
          ),
        }
      : {}),
  });
}

if (options.terminalHoldMilliseconds > 0) await Bun.sleep(options.terminalHoldMilliseconds);
completeNativeDesktopEntry(hasRunError, runError, cleanupErrors);
