import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import initCanvasKit from "../../vendor/canvaskit/canvaskit.cjs";
import {
  CORE_FONT_ASSETS,
  CORE_FONT_FACES,
  requireNativeFontRoles,
} from "../../sdk/platform/font-assets.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { UiKeyboard } from "../../sdk/platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../sdk/platform/ui-scheduler.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import type { AppVfs } from "../../sdk/system/files/internal/vfs-instance.ts";
import { APP_TABLE as APPS } from "../../shell/app-table.ts";
import { manifest as nativeCalcReference } from "../../apps/calc/manifest.ts";
import { listRunningProcesses, type AppManifest } from "../../sdk/system/apps.ts";
import {
  NATIVE_DESKTOP_ACCEPTANCE_POINTS,
  inspectNativeDesktopCalcAcceptance,
  inspectNativeDesktopCalcDisplays,
} from "./native-desktop-input-acceptance.ts";
import {
  NativeDesktopCatalogChild,
  type NativeDesktopCatalogAcceptanceContext,
  type NativeDesktopCatalogCheckpointSemantic,
  type NativeDesktopCatalogTransport,
  type NativeDesktopSurfaceOffer,
} from "./native-desktop-catalog-child.ts";

const repository = resolve(import.meta.dir, "../..");
// Calc moved to an installed Wrench project. Keep the native toolkit reference
// in this acceptance fixture so its existing pointer and frame assertions stay
// meaningful without putting a retired app back in the production catalog.
const TEST_APPS = { ...APPS, calc: nativeCalcReference };
const kit = await initCanvasKit({
  locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});
const fontFaces = Object.fromEntries(
  await Promise.all(
    Object.values(CORE_FONT_FACES).map(
      async (asset) =>
        [asset.id, new Uint8Array(await readFile(resolve(repository, asset.path))).buffer] as const,
    ),
  ),
);
const fonts = {
  faces: fontFaces,
  stacks: Object.fromEntries(
    Object.entries(CORE_FONT_ASSETS).map(([role, stack]) => [role, stack.map(({ id }) => id)]),
  ),
};

class Transport implements NativeDesktopCatalogTransport {
  readonly accepts: bigint[] = [];
  readonly rejects: bigint[] = [];
  readonly surfaceTransactions: string[] = [];
  readonly commands: string[] = [];
  readonly activations: Array<readonly [bigint, bigint]> = [];
  readonly acknowledgements: bigint[] = [];
  readonly commits: Array<{ generation: bigint; sequence: bigint; pixels: Uint8Array }> = [];
  readonly checkpoints: Array<readonly [number, number, bigint, bigint, bigint, boolean]> = [];
  rejectionBackpressure = 0;
  acceptHook: (() => void) | null = null;
  acceptThrows = false;
  acceptError: unknown = undefined;
  commitThrows = false;
  commitError: unknown = undefined;
  checkpointBackpressure = 0;

  acceptSurface(generation: bigint) {
    this.acceptHook?.();
    if (this.acceptThrows) throw this.acceptError;
    this.accepts.push(generation);
    this.surfaceTransactions.push(`accept:${String(generation)}`);
    this.commands.push(`accept:${String(generation)}`);
    return { accepted: true };
  }
  rejectSurface(generation: bigint) {
    if (this.rejectionBackpressure > 0) {
      this.rejectionBackpressure--;
      return { rejected: false, reason: "backpressured" as const };
    }
    this.rejects.push(generation);
    this.surfaceTransactions.push(`reject:${String(generation)}`);
    this.commands.push(`reject:${String(generation)}`);
    return { rejected: true };
  }
  activateInputGeometry(revision: bigint, generation: bigint) {
    this.activations.push([revision, generation]);
    this.commands.push(`activate:${String(revision)}:${String(generation)}`);
    return { accepted: true };
  }
  acknowledgeInputResync(token: bigint) {
    this.acknowledgements.push(token);
    this.commands.push(`ack:${String(token)}`);
    return { accepted: true };
  }
  commitBgraFrame(
    generation: bigint,
    sequence: bigint,
    pixels: Uint8Array,
    _width: number,
    _height: number,
    _rowBytes: number,
  ) {
    if (this.commitThrows) throw this.commitError;
    this.commits.push({ generation, sequence, pixels: pixels.slice() });
    this.commands.push(`commit:${String(generation)}:${String(sequence)}`);
    return { accepted: true };
  }
  commitCatalogFixtureCheckpoint(
    stage: 1 | 2 | 4,
    semanticState: 1 | 2 | 3,
    generation: bigint,
    geometryRevision: bigint,
    frameSequence: bigint,
  ) {
    const accepted = this.checkpointBackpressure === 0;
    if (!accepted) this.checkpointBackpressure--;
    this.checkpoints.push([
      stage,
      semanticState,
      generation,
      geometryRevision,
      frameSequence,
      accepted,
    ]);
    this.commands.push(
      `checkpoint:${String(stage)}:${String(semanticState)}:${String(generation)}:${String(geometryRevision)}:${String(frameSequence)}:${String(accepted)}`,
    );
    return accepted ? { accepted: true } : { accepted: false, reason: "backpressured" as const };
  }
}

function offer(generation: bigint, revision: bigint, width = 700): NativeDesktopSurfaceOffer {
  const height = 500;
  return Object.freeze({
    type: "surface-offer",
    generation,
    geometryRevision: revision,
    width,
    height,
    rowBytes: width * 4,
    scale: 1,
  });
}

let sequence = 0n;
function inputBatch<const T extends Record<string, unknown>>(...observations: readonly T[]) {
  return {
    type: "native-input-batch" as const,
    session: 90n,
    observations: observations.map((observation) => ({
      epoch: 1n,
      firstSequence: ++sequence,
      lastSequence: sequence,
      timestampNanoseconds: sequence,
      ...observation,
    })),
  };
}

function geometryValue(revision: bigint, generation: bigint, width = 700) {
  return {
    revision,
    surfaceGeneration: generation,
    logicalWidth: width,
    logicalHeight: 500,
    scale: 1,
    pixelWidth: width,
    pixelHeight: 500,
  };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const unusedAppVfs = Object.freeze({}) as AppVfs;

interface HarnessOptions {
  readonly catalog?: Readonly<Record<string, AppManifest>>;
  readonly appId?: string;
  readonly instances?: number;
  readonly fontReady?: () => Promise<void>;
  readonly beforeAllocate?: (
    role: "bootstrap" | "offered",
    attempt: number,
  ) => void | Promise<void>;
  readonly openFixture?: (openCatalogApp: () => Promise<void>, index: number) => Promise<void>;
  readonly afterOpen?: (context: NativeDesktopCatalogAcceptanceContext) => void | Promise<void>;
  readonly checkpoint?: (
    windows: readonly Window[],
  ) => NativeDesktopCatalogCheckpointSemantic | null;
  readonly viewportWidth?: number;
  readonly arrange?: (windows: readonly Window[]) => void;
  readonly onServiceDispose?: () => void;
}

function harness(options: HarnessOptions = {}) {
  return promiseFrom(() => {
    const maximumWidth = options.viewportWidth ?? 700;
    const scheduler = new ManualUiScheduler();
    const keyboard = new UiKeyboard();
    const text = new SkiaText(kit, fonts);
    const transport = new Transport();
    let allocated = 0;
    let released = 0;
    let serviceReleases = 0;
    let textReleases = 0;
    let allocationAttempts = 0;
    const child = new NativeDesktopCatalogChild({
      catalog: options.catalog ?? TEST_APPS,
      kit,
      scheduler,
      transport,
      vfs: unusedAppVfs,
      maximumCanvasKitBytes: 2 * maximumWidth * 500 * 4,
      maximumSnapshotBytes: maximumWidth * 500 * 4,
      text: {
        ownership: "owned",
        value: text,
        dispose: () => {
          textReleases++;
          text.dispose();
        },
      },
      services: {
        ownership: "owned",
        value: {
          preferences: {
            read: () => ({
              palette: themePalette("light"),
              colorScheme: "light",
              reducedMotion: true,
            }),
            subscribe: () => () => {},
          },
          scheduler,
          keyboard,
          links: {
            open(href) {
              throw new Error(`Catalog fixture has no link navigation: ${href}`);
            },
          },
          fonts: {
            ready: async (roles) => {
              await options.fontReady?.();
              requireNativeFontRoles(fonts, roles);
            },
          },
          assets: {
            read: async (path, signal) =>
              new Uint8Array(await readFile(resolve(repository, path), { signal })),
          },
        },
        dispose: () => {
          serviceReleases++;
          options.onServiceDispose?.();
          scheduler.dispose();
          keyboard.dispose();
        },
      },
      allocateSurface: async (surfaceOffer, role) => {
        await options.beforeAllocate?.(role, ++allocationAttempts);
        const byteLength = surfaceOffer.rowBytes * surfaceOffer.height;
        const pixels = kit.Malloc(Uint8Array, byteLength);
        const surface = kit.MakeRasterDirectSurface(
          {
            width: surfaceOffer.width,
            height: surfaceOffer.height,
            colorType: kit.ColorType.BGRA_8888,
            alphaType: kit.AlphaType.Premul,
            colorSpace: kit.ColorSpace.SRGB,
          },
          pixels,
          surfaceOffer.rowBytes,
        );
        if (!surface) {
          kit.Free(pixels);
          throw new Error("Test CanvasKit surface allocation failed");
        }
        allocated++;
        let disposed = false;
        return {
          surface,
          pixels: () => {
            const bytes = pixels.toTypedArray();
            if (!(bytes instanceof Uint8Array))
              throw new TypeError("Catalog fixture allocated non-byte pixels");
            return bytes;
          },
          dispose: () => {
            if (disposed) return;
            disposed = true;
            released++;
            surface.dispose();
            kit.Free(pixels);
          },
        };
      },
      fixture: {
        appId: options.appId ?? "calc",
        instances: options.instances ?? 2,
        arrange: (windows) => {
          if (options.arrange) options.arrange(windows);
          else {
            windows[0]?.setGeometry({ left: 20, top: 20 });
            windows[1]?.setGeometry({ left: 350, top: 20 });
          }
        },
        open: options.openFixture,
        afterOpen: options.afterOpen,
        checkpoint: options.checkpoint,
      },
    });
    return {
      child,
      scheduler,
      transport,
      counts: () => ({ allocated, released, serviceReleases, textReleases }),
    };
  });
}

function liveHandshake(revision: bigint, generation: bigint, width = 700) {
  return inputBatch(
    { kind: 2, ...geometryValue(revision, generation, width) },
    {
      kind: 9,
      token: revision,
      focused: true,
      keyboardReleased: true,
      pointerButtons: 0,
      pressedStatePolicy: 1,
      ...geometryValue(revision, generation, width),
    },
    { kind: 10, token: revision, ...geometryValue(revision, generation, width) },
  );
}

function precompositionLoss(revision: bigint, width = 700) {
  return inputBatch(
    { kind: 1, ...geometryValue(revision, 0n, width) },
    { kind: 6, focused: true },
    { kind: 8, reason: 1, previousEpoch: 1n },
  );
}

describe("native desktop catalog child composition", () => {
  test("opens an app from the current production catalog", async () => {
    const fixture = await harness({ catalog: APPS, appId: "settings-display", instances: 1 });
    fixture.child.enqueue([offer(1n, 10n)]);
    await fixture.child.drain();
    expect(fixture.child.failure).toBeUndefined();
    expect(fixture.child.evidence).toMatchObject({
      catalogSize: Object.keys(APPS).length,
      windows: 1,
      roots: 1,
    });
    expect(
      fixture.child.evidence.processes.some(
        (process) => process.id === "settings-display" && process.windowCount === 1,
      ),
    ).toBe(true);
    await fixture.child.dispose();
    expect(fixture.counts().released).toBe(fixture.counts().allocated);
  });

  test("runs the private acceptance callback against native reference roots before offered publication", async () => {
    const routed: boolean[][] = [];
    let afterOpenCalls = 0;
    const fixture = await harness({
      afterOpen: (context) => {
        afterOpenCalls++;
        expect(listRunningProcesses()).toEqual(fixture.child.evidence.processes);
        for (const [index, window] of context.windows.entries()) {
          let control: WidgetNode | null = null;
          const visit = (node: WidgetNode) => {
            if (node.kind === "button" && widgetKernel(node).state.semantics.label === "7")
              control = node;
            for (const child of node.childNodes) visit(child);
          };
          visit(window);
          const readControl = (): WidgetNode | null => control;
          const mountedControl = readControl();
          if (!mountedControl) throw new Error("Calculator 7 control was not mounted");
          const rect = mountedControl.measure();
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          routed.push([
            ...context.routePointer([
              { type: "down", x, y, pointerId: 31 + index, button: 0, buttons: 1 },
              { type: "up", x, y, pointerId: 31 + index, button: 0, buttons: 0 },
            ]),
          ]);
        }
      },
    });
    fixture.child.enqueue([offer(1n, 10n)]);
    await fixture.child.drain();
    expect(fixture.child.failure).toBeUndefined();
    expect(routed).toHaveLength(2);
    expect(
      inspectNativeDesktopCalcDisplays(fixture.child.inspectAcceptanceInputRoots([]).windows),
    ).toEqual(["7", "7"]);
    expect(fixture.transport.surfaceTransactions[0]).toBe("accept:1");
    fixture.child.enqueue([offer(2n, 11n, 680)]);
    await fixture.child.drain();
    expect(afterOpenCalls).toBe(1);
    await fixture.child.dispose();
  });

  test("retains whole precomposition geometry/focus/loss batches in FIFO order across polls", async () => {
    for (const delivery of ["separate-drain", "same-poll"] as const) {
      const fixture = await harness();
      const precomposition = [precompositionLoss(9n), precompositionLoss(10n)] as const;
      if (delivery === "separate-drain") {
        fixture.child.enqueue(precomposition);
        await fixture.child.drain();
        expect(fixture.child.evidence).toMatchObject({
          retainedInputBatches: 2,
          windows: 0,
          roots: 0,
        });
        fixture.child.enqueue([offer(1n, 10n)]);
      } else {
        fixture.child.enqueue([...precomposition, offer(1n, 10n)]);
      }
      await fixture.child.drain();
      expect(fixture.child.failure).toBeUndefined();
      expect(fixture.child.evidence.retainedInputBatches).toBe(0);
      expect(fixture.transport.accepts).toEqual([1n]);
      expect(fixture.transport.activations).toEqual([[10n, 1n]]);
      expect(fixture.transport.acknowledgements).toEqual([]);
      expect(fixture.transport.commands).toEqual(["accept:1", "activate:10:1"]);

      fixture.child.enqueue([liveHandshake(10n, 1n)]);
      await fixture.child.drain();
      expect(fixture.transport.acknowledgements).toEqual([10n]);
      expect(fixture.transport.commands).toEqual(["accept:1", "activate:10:1", "ack:10"]);
      await fixture.child.dispose();
      expect(fixture.counts().released).toBe(fixture.counts().allocated);
    }
  });

  test("bounds precomposition retention and enters terminal cleanup without partial delivery", async () => {
    const fixture = await harness();
    fixture.child.enqueue(
      Array.from({ length: 33 }, () => inputBatch({ kind: 6, focused: false })),
    );
    await fixture.child.drain();
    expect(fixture.child.failed).toBe(true);
    expect(String(fixture.child.failure)).toContain("precomposition input queue");
    expect(fixture.child.evidence).toMatchObject({
      retainedInputBatches: 0,
      windows: 0,
      roots: 0,
    });
    fixture.child.enqueue([offer(1n, 10n)]);
    await fixture.child.drain();
    expect(fixture.transport.rejects).toEqual([1n]);
    await fixture.child.dispose();
    expect(fixture.counts()).toEqual({
      allocated: 0,
      released: 0,
      serviceReleases: 1,
      textReleases: 1,
    });
  });

  test("opens two native Calculator reference roots and publishes only receipt-bound pixels", async () => {
    const fixture = await harness();
    fixture.child.enqueue([offer(1n, 10n)]);
    await fixture.child.drain();
    expect(fixture.child.failure).toBeUndefined();
    expect(fixture.transport.accepts).toEqual([1n]);
    expect(fixture.transport.activations).toEqual([]);
    fixture.child.advance(0);
    fixture.child.flushPresentation();
    expect(fixture.transport.commits).toEqual([]);

    fixture.child.enqueue([inputBatch({ kind: 1, ...geometryValue(10n, 0n) })]);
    await fixture.child.drain();
    expect(fixture.transport.activations).toEqual([[10n, 1n]]);
    expect(fixture.child.evidence).toMatchObject({
      catalogSize: Object.keys(TEST_APPS).length,
      windows: 2,
      roots: 2,
      buttonCounts: [19, 19],
      currentCanvasKitBytes: 700 * 500 * 4,
      peakCanvasKitBytes: 2 * 700 * 500 * 4,
    });
    expect(
      fixture.child.evidence.processes.some(
        (process) => process.id === "calc" && process.windowCount === 2,
      ),
    ).toBe(true);

    fixture.child.enqueue([liveHandshake(10n, 1n)]);
    await fixture.child.drain();
    expect(fixture.transport.acknowledgements).toEqual([10n]);
    fixture.child.advance(0);
    expect(fixture.child.evidence.pendingSnapshotBytes).toBe(700 * 500 * 4);
    fixture.child.flushPresentation();
    expect(fixture.transport.commits).toHaveLength(1);
    expect(fixture.transport.commits[0]).toMatchObject({ generation: 1n, sequence: 1n });

    fixture.child.enqueue([
      inputBatch({
        kind: 5,
        phase: 1,
        location: 0,
        scancode: 4,
        keycode: 97,
        raw: 4,
        modifiers: 0,
        repeat: false,
      }),
    ]);
    await fixture.child.drain();
    fixture.child.advance(16);
    fixture.child.flushPresentation();
    expect(fixture.child.evidence.keyObservationsUnavailable).toBe(1);
    expect(fixture.transport.commits).toHaveLength(1);

    await fixture.child.dispose();
    expect(fixture.counts()).toEqual({
      allocated: 2,
      released: 2,
      serviceReleases: 1,
      textReleases: 1,
    });
    expect(fixture.child.evidence).toMatchObject({
      windows: 0,
      roots: 0,
      currentCanvasKitBytes: 0,
      pendingSnapshotBytes: 0,
      queuedEvents: 0,
      runtimeScheduled: 0,
    });
  });

  test("reference fixture coordinates remain inside real controls and current root receipts", async () => {
    const width = 960;
    const fixture = await harness({
      viewportWidth: width,
      arrange: (windows) => {
        windows[0]?.setGeometry({ left: 20, top: 20 });
        windows[1]?.setGeometry({ left: 500, top: 20 });
      },
    });
    fixture.child.enqueue([
      offer(1n, 10n, width),
      inputBatch({ kind: 1, ...geometryValue(10n, 0n, width) }),
      liveHandshake(10n, 1n, width),
    ]);
    await fixture.child.drain();
    fixture.child.advance(0);
    fixture.child.flushPresentation();
    const inspected = fixture.child.inspectAcceptanceInputRoots(
      NATIVE_DESKTOP_ACCEPTANCE_POINTS.map(({ name: point, x, y }) => ({ point, x, y })),
    );
    const evidence = inspectNativeDesktopCalcAcceptance(inspected.windows, inspected.routes);
    expect(evidence.controls.map(({ point }) => point)).toEqual([
      "first-7",
      "second-8",
      "second-9",
    ]);
    const secondNine = required(
      evidence.controls.find(({ point }) => point === "second-9"),
      "scripts/native/native-desktop-catalog-child.test.ts:562",
    );
    expect(secondNine.rect.left).toBeLessThan(620);
    expect(secondNine.rect.right).toBeGreaterThan(620);
    fixture.child.enqueue([
      inputBatch(
        {
          kind: 3,
          pointerId: 1n,
          phase: 2,
          pointerType: 1,
          button: 0,
          capture: 3,
          buttons: 1,
          modifiers: 0,
          x: 50,
          y: 151,
          deltaX: 0,
          deltaY: 0,
          pressure: 0,
          primary: true,
          sampleCount: 1,
        },
        {
          kind: 3,
          pointerId: 1n,
          phase: 3,
          pointerType: 1,
          button: 0,
          capture: 1,
          buttons: 0,
          modifiers: 0,
          x: 50,
          y: 151,
          deltaX: 0,
          deltaY: 0,
          pressure: 0,
          primary: true,
          sampleCount: 1,
        },
      ),
    ]);
    await fixture.child.drain();
    fixture.child.advance(16);
    fixture.child.flushPresentation();
    expect(inspectNativeDesktopCalcDisplays(inspected.windows)).toEqual(["7", "0"]);
    await fixture.child.dispose();
    expect(fixture.counts().released).toBe(fixture.counts().allocated);
  });

  test("queues immutable checkpoint metadata only after its exact frame commit is accepted", async () => {
    const fixture = await harness({
      checkpoint: () => Object.freeze({ stage: 1, semanticState: 1 }),
    });
    fixture.transport.checkpointBackpressure = 1;
    fixture.child.enqueue([
      offer(1n, 10n),
      inputBatch({ kind: 1, ...geometryValue(10n, 0n) }),
      liveHandshake(10n, 1n),
    ]);
    await fixture.child.drain();
    fixture.child.advance(0);
    expect(fixture.transport.checkpoints).toEqual([]);
    fixture.child.flushPresentation();
    expect(fixture.transport.commits).toHaveLength(1);
    expect(fixture.transport.checkpoints).toEqual([[1, 1, 1n, 10n, 1n, false]]);
    expect(fixture.child.evidence).toMatchObject({
      pendingCatalogCheckpoint: 1,
      confirmedCatalogCheckpoints: 0,
    });
    fixture.child.flushPresentation();
    expect(fixture.transport.commits).toHaveLength(1);
    expect(fixture.transport.checkpoints).toEqual([
      [1, 1, 1n, 10n, 1n, false],
      [1, 1, 1n, 10n, 1n, true],
    ]);
    expect(fixture.child.evidence).toMatchObject({
      pendingCatalogCheckpoint: null,
      confirmedCatalogCheckpoints: 1,
    });
    expect(
      fixture.transport.commands.findIndex((value) => value.startsWith("commit:")),
    ).toBeLessThan(
      fixture.transport.commands.findIndex((value) => value.startsWith("checkpoint:")),
    );
    await fixture.child.dispose();
    expect(fixture.counts().released).toBe(fixture.counts().allocated);
  });

  test("does not accept a generation superseded while asynchronous font/catalog setup is pending", async () => {
    const fontsGate = deferred();
    const fontsEntered = deferred();
    let entered = false;
    const fixture = await harness({
      fontReady: async () => {
        if (!entered) {
          entered = true;
          fontsEntered.resolve();
        }
        await fontsGate.promise;
      },
    });
    fixture.transport.rejectionBackpressure = 1;
    fixture.child.enqueue([precompositionLoss(10n)]);
    await fixture.child.drain();
    expect(fixture.child.evidence.retainedInputBatches).toBe(1);
    fixture.child.enqueue([offer(1n, 10n)]);
    const draining = fixture.child.drain();
    await fontsEntered.promise;
    fixture.child.enqueue([
      inputBatch({ kind: 1, ...geometryValue(11n, 0n) }),
      offer(2n, 11n),
      { type: "retire-request", generation: 1n },
    ]);
    fontsGate.resolve();
    await draining;
    expect(fixture.transport.surfaceTransactions).toEqual([]);
    await fixture.child.drain();
    expect(fixture.child.failure).toBeUndefined();
    expect(fixture.transport.rejects).toEqual([1n]);
    expect(fixture.transport.accepts).toEqual([2n]);
    expect(fixture.transport.surfaceTransactions).toEqual(["reject:1", "accept:2"]);
    expect(fixture.transport.activations).toEqual([[11n, 2n]]);
    expect(fixture.child.evidence).toMatchObject({ windows: 2, roots: 2 });
    expect(fixture.child.evidence.buttonCounts).toEqual([19, 19]);
    expect(fixture.child.evidence.retainedInputBatches).toBe(0);
    expect(fixture.child.evidence.peakCanvasKitBytes).toBe(2 * 700 * 500 * 4);
    await fixture.child.dispose();
    expect(fixture.counts().released).toBe(fixture.counts().allocated);
  });

  test("releases terminal generation references across a long resize cycle", async () => {
    const fixture = await harness();
    fixture.child.enqueue([offer(1n, 10n), inputBatch({ kind: 1, ...geometryValue(10n, 0n) })]);
    await fixture.child.drain();
    for (let generation = 2; generation <= 24; generation++) {
      const revision = BigInt(generation + 9);
      const width = generation % 2 === 0 ? 680 : 700;
      fixture.child.enqueue([
        offer(BigInt(generation), revision, width),
        inputBatch({ kind: 1, ...geometryValue(revision, 0n, width) }),
      ]);
      await fixture.child.drain();
      fixture.child.enqueue([
        { type: "retire-request", generation: BigInt(generation - 1) },
        { type: "surface-retire", generation: BigInt(generation - 1) },
      ]);
      await fixture.child.drain();
      expect(fixture.child.evidence).toMatchObject({
        terminalGenerationCount: 0,
        surfaceFrames: 1,
        retainedInputBatches: 0,
      });
    }
    expect(fixture.child.failure).toBeUndefined();
    expect(fixture.transport.accepts).toHaveLength(24);
    expect(fixture.transport.activations).toHaveLength(24);
    expect(fixture.child.evidence.peakCanvasKitBytes).toBeLessThanOrEqual(2 * 700 * 500 * 4);
    await fixture.child.dispose();
    expect(fixture.counts().released).toBe(fixture.counts().allocated);
  });

  test("retains an offered generation until its newer geometry arrives in a later poll", async () => {
    const fixture = await harness();
    fixture.child.enqueue([offer(1n, 10n), inputBatch({ kind: 1, ...geometryValue(10n, 0n) })]);
    await fixture.child.drain();
    expect(fixture.transport.accepts).toEqual([1n]);
    expect(fixture.transport.activations).toEqual([[10n, 1n]]);

    fixture.child.enqueue([offer(2n, 11n, 680)]);
    await fixture.child.drain();
    expect(fixture.child.failure).toBeUndefined();
    expect(fixture.transport.accepts).toEqual([1n, 2n]);
    expect(fixture.transport.rejects).toEqual([]);
    expect(fixture.transport.activations).toEqual([[10n, 1n]]);

    fixture.child.enqueue([inputBatch({ kind: 1, ...geometryValue(11n, 0n, 680) })]);
    await fixture.child.drain();
    expect(fixture.transport.activations).toEqual([
      [10n, 1n],
      [11n, 2n],
    ]);
    expect(fixture.child.evidence).toMatchObject({
      windows: 2,
      roots: 2,
      retainedInputBatches: 0,
      failed: false,
    });
    await fixture.child.dispose();
    expect(fixture.counts().released).toBe(fixture.counts().allocated);
  });

  test("unwinds exact owners and drains crossing retire/reject after setup failure", async () => {
    const fontsGate = deferred();
    const fontsEntered = deferred();
    const fixture = await harness({
      fontReady: async () => {
        fontsEntered.resolve();
        await fontsGate.promise;
        throw new Error("injected font setup failure");
      },
    });
    fixture.child.enqueue([offer(1n, 10n)]);
    const draining = fixture.child.drain();
    await fontsEntered.promise;
    fixture.child.enqueue([
      { type: "retire-request", generation: 1n },
      { type: "surface-rejected", generation: 1n, reason: "setup-failed" },
    ]);
    fontsGate.resolve();
    await draining;
    await fixture.child.drain();
    expect(String(fixture.child.failure)).toContain("injected font setup failure");
    expect(fixture.child.evidence).toMatchObject({
      windows: 0,
      roots: 0,
      queuedEvents: 0,
      currentCanvasKitBytes: 0,
    });
    await fixture.child.dispose();
    expect(fixture.counts()).toEqual({
      allocated: 2,
      released: 2,
      serviceReleases: 1,
      textReleases: 1,
    });
  });

  test("disposal during a late surface allocation owns one stable completion and no resurrection", async () => {
    const allocationEntered = deferred();
    const allocationGate = deferred();
    let nestedDisposal: Promise<void> | null = null;
    const fixture = await harness({
      beforeAllocate: async (_role, attempt) => {
        if (attempt !== 1) return;
        allocationEntered.resolve();
        await allocationGate.promise;
      },
      onServiceDispose: () => {
        nestedDisposal = fixture.child.dispose();
      },
    });
    fixture.child.enqueue([offer(1n, 10n)]);
    const draining = fixture.child.drain();
    await allocationEntered.promise;
    const disposal = fixture.child.dispose();
    expect(fixture.child.dispose()).toBe(disposal);
    allocationGate.resolve();
    await Promise.all([draining, disposal]);
    const readNestedDisposal = (): Promise<void> | null => nestedDisposal;
    expect(readNestedDisposal()).toBe(disposal);
    expect(fixture.child.evidence).toMatchObject({
      disposed: true,
      failed: false,
      windows: 0,
      roots: 0,
      currentCanvasKitBytes: 0,
    });
    expect(fixture.counts()).toEqual({
      allocated: 1,
      released: 1,
      serviceReleases: 1,
      textReleases: 1,
    });
  });

  test("disposal during asynchronous host font initialization retires the late host owner", async () => {
    const fontsEntered = deferred();
    const fontsGate = deferred();
    const fixture = await harness({
      fontReady: async () => {
        fontsEntered.resolve();
        await fontsGate.promise;
      },
    });
    fixture.child.enqueue([offer(1n, 10n)]);
    const draining = fixture.child.drain();
    await fontsEntered.promise;
    const disposal = fixture.child.dispose();
    fontsGate.resolve();
    await Promise.all([draining, disposal]);
    expect(fixture.child.evidence).toMatchObject({
      disposed: true,
      failed: false,
      windows: 0,
      roots: 0,
      currentCanvasKitBytes: 0,
    });
    expect(fixture.counts()).toEqual({
      allocated: 2,
      released: 2,
      serviceReleases: 1,
      textReleases: 1,
    });
  });

  test("an asynchronous provider may await the stable disposal without a drain cycle", async () => {
    const fontsEntered = deferred();
    const serviceReleased = deferred();
    let fixture!: Awaited<ReturnType<typeof harness>>;
    fixture = await harness({
      fontReady: async () => {
        fontsEntered.resolve();
        await fixture.child.dispose();
      },
      onServiceDispose: () => {
        serviceReleased.resolve();
      },
    });
    fixture.child.enqueue([offer(1n, 10n)]);
    const draining = fixture.child.drain();
    await fontsEntered.promise;
    const disposal = fixture.child.dispose();
    expect(fixture.child.dispose()).toBe(disposal);
    await Promise.all([draining, disposal]);
    await serviceReleased.promise;
    expect(fixture.child.evidence).toMatchObject({ disposed: true, failed: false, windows: 0 });
    expect(fixture.counts()).toEqual({
      allocated: 2,
      released: 2,
      serviceReleases: 1,
      textReleases: 1,
    });
  });

  test("disposal during the runtime-open await cannot publish a late process or deadlock", async () => {
    const openEntered = deferred();
    const openGate = deferred();
    const fixture = await harness({
      openFixture: async (openCatalogApp, index) => {
        if (index !== 0) return openCatalogApp();
        const opening = openCatalogApp();
        openEntered.resolve();
        await openGate.promise;
        await opening;
      },
    });
    fixture.child.enqueue([offer(1n, 10n)]);
    const draining = fixture.child.drain();
    await openEntered.promise;
    const disposal = fixture.child.dispose();
    openGate.resolve();
    await Promise.all([draining, disposal]);
    expect(fixture.child.evidence).toMatchObject({
      disposed: true,
      failed: false,
      windows: 0,
      roots: 0,
      processes: [],
      currentCanvasKitBytes: 0,
    });
    expect(fixture.counts().released).toBe(fixture.counts().allocated);
  });

  test("publishes the drain guard before a transport callback can reenter drain", async () => {
    const fixture = await harness();
    let nestedDrain: Promise<void> | null = null;
    fixture.transport.acceptHook = () => {
      nestedDrain = fixture.child.drain();
    };
    fixture.child.enqueue([offer(1n, 10n)]);
    const draining = fixture.child.drain();
    await draining;
    const readNestedDrain = (): Promise<void> | null => nestedDrain;
    expect(readNestedDrain()).toBe(draining);
    expect(fixture.transport.accepts).toEqual([1n]);
    await fixture.child.dispose();
  });

  test("records throw undefined as a terminal failure without losing its exact value", async () => {
    const fixture = await harness();
    fixture.transport.acceptThrows = true;
    fixture.transport.acceptError = undefined;
    fixture.child.enqueue([offer(1n, 10n)]);
    await fixture.child.drain();
    expect(fixture.child.failed).toBe(true);
    expect(fixture.child.failure).toBeUndefined();
    expect(fixture.child.evidence).toMatchObject({ windows: 0, roots: 0, failed: true });
    await fixture.child.dispose();
    expect(fixture.counts().released).toBe(fixture.counts().allocated);
  });

  test("commit and scheduler faults enter terminal ownership cleanup before disposal", async () => {
    const commitFixture = await harness();
    commitFixture.child.enqueue([
      offer(1n, 10n),
      inputBatch({ kind: 1, ...geometryValue(10n, 0n) }),
      liveHandshake(10n, 1n),
    ]);
    await commitFixture.child.drain();
    commitFixture.child.advance(0);
    const commitError = new Error("injected commit fault");
    commitFixture.transport.commitThrows = true;
    commitFixture.transport.commitError = commitError;
    expect(() => {
      commitFixture.child.flushPresentation();
    }).toThrow(commitError);
    expect(commitFixture.child.failed).toBe(true);
    expect(commitFixture.child.evidence).toMatchObject({ windows: 0, roots: 0, failed: true });
    await commitFixture.child.dispose();
    expect(() => listRunningProcesses()).toThrow("Application runtime has not been composed");
    expect(commitFixture.child.evidence).toMatchObject({ windows: 0, roots: 0, failed: true });
    expect(commitFixture.counts().released).toBe(commitFixture.counts().allocated);

    const advanceFixture = await harness();
    advanceFixture.child.enqueue([offer(2n, 20n)]);
    await advanceFixture.child.drain();
    const advanceError = new Error("injected scheduler fault");
    advanceFixture.scheduler.frame(() => {
      throw advanceError;
    });
    expect(() => {
      advanceFixture.child.advance(0);
    }).toThrow(advanceError);
    expect(advanceFixture.child.failed).toBe(true);
    expect(advanceFixture.child.evidence).toMatchObject({ windows: 0, roots: 0, failed: true });
    await advanceFixture.child.dispose();
    expect(advanceFixture.child.evidence).toMatchObject({ windows: 0, roots: 0, failed: true });
    expect(advanceFixture.counts().released).toBe(advanceFixture.counts().allocated);
  });
});
