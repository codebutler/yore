#!/usr/bin/env bun
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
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
import { APP_TABLE as APPS } from "../../shell/app-table.ts";
import { createNativeVfs } from "../../sdk/system/files/internal/native-vfs.ts";
import { applicationVfs, type VfsInstance } from "../../sdk/system/files/internal/vfs-instance.ts";
import initCanvasKit from "../../vendor/canvaskit/canvaskit.cjs";
import {
  NativeDesktopCatalogChild,
  type NativeDesktopCatalogAcceptanceContext,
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

type AcceptanceFixture =
  | Readonly<{ kind: "calc" }>
  | Readonly<{ kind: "desktop"; vfsRoot: string }>
  | Readonly<{
      kind: "brush";
      mode: "draw" | "reopen";
      vfsRoot: string;
    }>
  | Readonly<{
      kind: "manual";
      appId: keyof typeof APPS;
      vfsRoot: string;
    }>;

interface BrushAcceptanceEvidence {
  readonly mode: "draw" | "reopen";
  readonly pointerClassification: "synthetic-router" | "none";
  readonly canvasCount: number;
  readonly beforeCanvasPngSha256: string;
  readonly canvasPngSha256: string;
  readonly routeResults: readonly boolean[];
  readonly inode?: string;
  readonly path?: string;
  readonly recordType?: string;
  readonly bodySha256?: string;
  readonly bodyPngSha256?: string;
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
const developmentRoot = process.env.YORE_NATIVE_DEVELOPMENT_ROOT;
if (developmentRoot) {
  assert.ok(isAbsolute(developmentRoot), "Development root must be absolute");
  assert.equal(resolve(developmentRoot, "scripts/native"), import.meta.dir);
}
const canvasKitDirectory = developmentRoot
  ? resolve(developmentRoot, "vendor/canvaskit")
  : resolve(resources, "canvaskit");
const assetDirectory = developmentRoot ?? resolve(resources, "assets");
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

function failureDetail(value: unknown): string {
  if (typeof value === "object" && value && "stack" in value)
    return String((value as { stack?: unknown }).stack);
  return String(value);
}

async function readAcceptanceFixture(evidencePath: string): Promise<AcceptanceFixture> {
  const path = `${evidencePath}.fixture.json`;
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return Object.freeze({ kind: "calc" });
    throw error;
  }
  const value = JSON.parse(source) as Record<string, unknown>;
  if (value.schema === 1 && (value.kind === "manual" || value.kind === "desktop")) {
    const profileRoot = resolve(homedir(), "Library/Application Support/Yore Native Test");
    if (
      (value.kind === "manual" &&
        (typeof value.appId !== "string" || !Object.hasOwn(APPS, value.appId))) ||
      typeof value.vfsRoot !== "string" ||
      !isAbsolute(value.vfsRoot)
    )
      throw new TypeError("Native desktop manual fixture sidecar is invalid");
    const fromProfileRoot = relative(profileRoot, resolve(value.vfsRoot));
    if (
      fromProfileRoot === ".." ||
      fromProfileRoot.startsWith(`..${sep}`) ||
      isAbsolute(fromProfileRoot)
    )
      throw new TypeError("Native desktop manual profile escaped Yore Native Test");
    if (value.kind === "desktop")
      return Object.freeze({ kind: "desktop", vfsRoot: resolve(value.vfsRoot) });
    return Object.freeze({
      kind: "manual",
      appId: value.appId as keyof typeof APPS,
      vfsRoot: resolve(value.vfsRoot),
    });
  }
  if (
    value.schema !== 1 ||
    value.kind !== "brush" ||
    (value.mode !== "draw" && value.mode !== "reopen") ||
    typeof value.vfsRoot !== "string" ||
    !isAbsolute(value.vfsRoot) ||
    !value.vfsRoot.startsWith("/private/tmp/")
  )
    throw new TypeError("Native desktop acceptance fixture sidecar is invalid");
  return Object.freeze({ kind: "brush", mode: value.mode, vfsRoot: value.vfsRoot });
}

function snapshotBrushCanvas(context: NativeDesktopCatalogAcceptanceContext): Readonly<{
  canvasCount: number;
  pngSha256: string;
  rect: Readonly<{ left: number; top: number; width: number; height: number }>;
}> {
  const canvases = context.snapshotSkiaCanvases(0);
  if (canvases.length < 2)
    throw new Error("Native Brush acceptance expected base and preview Skia canvases");
  const base = canvases[0]!;
  return Object.freeze({
    canvasCount: canvases.length,
    pngSha256: sha256(base.png),
    rect: Object.freeze({
      left: base.rect.left,
      top: base.rect.top,
      width: base.rect.width,
      height: base.rect.height,
    }),
  });
}

async function collectBrushPersistence(
  vfs: VfsInstance,
  evidence: BrushAcceptanceEvidence,
): Promise<BrushAcceptanceEvidence> {
  const drafts = (await vfs.list("/Home/Library/Brush/Drafts")) as readonly Readonly<{
    id?: string;
    path?: string;
  }>[];
  if (drafts.length !== 1 || !drafts[0]?.id || !drafts[0]?.path)
    throw new Error("Native Brush acceptance expected exactly one durable draft inode");
  const record = (await vfs.readById(drafts[0].id)) as Readonly<{
    id?: string;
    path?: string;
    type?: string;
    body?: unknown;
  }>;
  if (typeof record.body !== "string" || !record.body.startsWith("data:image/png;base64,"))
    throw new Error("Native Brush acceptance did not persist a PNG data URL");
  const png = Uint8Array.from(
    Buffer.from(record.body.slice("data:image/png;base64,".length), "base64"),
  );
  const bodyPngSha256 = sha256(png);
  if (bodyPngSha256 !== evidence.canvasPngSha256)
    throw new Error("Native Brush persisted PNG differs from the rendered CanvasKit surface");
  return Object.freeze({
    ...evidence,
    inode: record.id,
    path: record.path,
    recordType: record.type,
    bodySha256: sha256(record.body),
    bodyPngSha256,
  });
}

const cleanupErrors: unknown[] = [];
let transport: NativeDesktopSessionTransport | null = null;
let child: NativeDesktopCatalogChild | null = null;
let scheduler: ManualUiScheduler | null = null;
let keyboard: UiKeyboard | null = null;
let text: SkiaText | null = null;
let nativeVfs: VfsInstance | null = null;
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
let vfsDisposedBeforeShutdownAck = false;
const inputDisplayHistory: (readonly [string, string])[] = [];
let latestInputAcceptance: NativeDesktopCalcAcceptanceState | null = null;
let acceptanceFixture: AcceptanceFixture = Object.freeze({ kind: "calc" });
let brushAcceptance: BrushAcceptanceEvidence | null = null;

try {
  acceptanceFixture = await readAcceptanceFixture(options.evidence);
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

  // The acceptance helper owns an explicit persistent root beside its
  // evidence. Native profile policy is intentionally not guessed here.
  nativeVfs = createNativeVfs({
    rootDirectory:
      acceptanceFixture.kind === "brush" ||
      acceptanceFixture.kind === "manual" ||
      acceptanceFixture.kind === "desktop"
        ? acceptanceFixture.vfsRoot
        : resolve(dirname(options.evidence), "vfs"),
    catalog: APPS,
  });
  await nativeVfs.init();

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
    vfs: applicationVfs(nativeVfs),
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
    shell: acceptanceFixture.kind === "desktop",
    fixture:
      acceptanceFixture.kind === "desktop"
        ? undefined
        : acceptanceFixture.kind === "calc"
          ? {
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
            }
          : acceptanceFixture.kind === "brush"
            ? {
                appId: "brush",
                instances: 1,
                arrange: (windows) => windows[0]?.setGeometry({ left: 20, top: 20 }),
                afterOpen: async (context: NativeDesktopCatalogAcceptanceContext) => {
                  const before = snapshotBrushCanvas(context);
                  let routeResults: readonly boolean[] = Object.freeze([]);
                  if (acceptanceFixture.kind === "brush" && acceptanceFixture.mode === "draw") {
                    const startX = before.rect.left + Math.min(30, before.rect.width / 4);
                    const startY = before.rect.top + Math.min(30, before.rect.height / 4);
                    const endX = before.rect.left + Math.min(100, before.rect.width / 2);
                    const endY = before.rect.top + Math.min(70, before.rect.height / 2);
                    routeResults = context.routePointer([
                      Object.freeze({
                        type: "down" as const,
                        x: startX,
                        y: startY,
                        pointerId: 41,
                        button: 0,
                        buttons: 1,
                        pointerType: "mouse" as const,
                        primary: true,
                      }),
                      Object.freeze({
                        type: "move" as const,
                        x: endX,
                        y: endY,
                        pointerId: 41,
                        button: 0,
                        buttons: 1,
                        pointerType: "mouse" as const,
                        primary: true,
                      }),
                      Object.freeze({
                        type: "up" as const,
                        x: endX,
                        y: endY,
                        pointerId: 41,
                        button: 0,
                        buttons: 0,
                        pointerType: "mouse" as const,
                        primary: true,
                      }),
                    ]);
                  }
                  const after = snapshotBrushCanvas(context);
                  if (
                    acceptanceFixture.kind === "brush" &&
                    acceptanceFixture.mode === "draw" &&
                    before.pngSha256 === after.pngSha256
                  )
                    throw new Error(
                      "Native Brush synthetic router stroke changed no CanvasKit pixels",
                    );
                  brushAcceptance = Object.freeze({
                    mode: acceptanceFixture.mode,
                    pointerClassification:
                      acceptanceFixture.mode === "draw" ? "synthetic-router" : "none",
                    canvasCount: after.canvasCount,
                    beforeCanvasPngSha256: before.pngSha256,
                    canvasPngSha256: after.pngSha256,
                    routeResults,
                  });
                },
              }
            : {
                appId: acceptanceFixture.appId,
                instances: 1,
                arrange: (windows) => windows[0]?.setGeometry({ left: 20, top: 20 }),
              },
  });
  resourcesTransferred = true;

  const deadline = startedAt + 12_000;
  let lastSchedulerAt = performance.now();
  let done = false;
  while (
    !done &&
    (acceptanceFixture.kind === "manual" ||
      acceptanceFixture.kind === "desktop" ||
      performance.now() < deadline)
  ) {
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
      if (acceptanceFixture.kind === "brush") {
        if (!brushAcceptance)
          throw new Error("Native Brush acceptance produced no canvas evidence");
        brushAcceptance = await collectBrushPersistence(nativeVfs, brushAcceptance);
      }
      // Manual desktop shutdown acknowledges only after the process runtime
      // (including awaited app onQuit saves) and the instance-owned VFS have
      // both drained. Automated fixtures retain their established evidence
      // ordering and perform VFS cleanup in the common finally block.
      if (acceptanceFixture.kind === "manual" || acceptanceFixture.kind === "desktop") {
        await nativeVfs.dispose();
        nativeVfs = null;
        vfsDisposedBeforeShutdownAck = true;
      }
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
  await attempt("native VFS", () => nativeVfs?.dispose());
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
      acceptanceFixture:
        acceptanceFixture.kind === "desktop"
          ? { mode: "desktop", vfsRoot: acceptanceFixture.vfsRoot }
          : acceptanceFixture.kind === "calc"
            ? { appId: "calc", instances: 2 }
            : acceptanceFixture.kind === "brush"
              ? { appId: "brush", instances: 1, mode: acceptanceFixture.mode }
              : {
                  appId: acceptanceFixture.appId,
                  instances: 1,
                  mode: "manual",
                  vfsRoot: acceptanceFixture.vfsRoot,
                },
      directAppImport: false,
      directCalculatorImport: false,
      brushAcceptance,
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
      compositionFailure: child?.failed ? failureDetail(child.failure) : null,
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
      vfsDisposedBeforeShutdownAck,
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
          errorMessage: failureDetail(runError),
        }
      : {}),
  });
}

if (options.terminalHoldMilliseconds > 0) await Bun.sleep(options.terminalHoldMilliseconds);
completeNativeDesktopEntry(hasRunError, runError, cleanupErrors);
