import { windowSystem } from "../../sdk/gui/internal/widgets/window.ts";
import { FULL_DAMAGE } from "../../sdk/platform/renderer/output-damage.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { registerWindowSystemAdapter } from "../../sdk/gui/internal/window-system-adapters.ts";
import { windowSystemDouble } from "../../sdk/gui/internal/testing/window-system-double.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import initCanvasKit from "../../vendor/canvaskit/canvaskit.cjs";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { Dispose, WidgetId } from "../../sdk/gui/widget-kernel.ts";
import {
  DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE,
  type DesktopInputAdmission,
  type DesktopInputRootReceipt,
  type DesktopInputRoots,
  type DesktopPointerSample,
  type DesktopWheelSample,
} from "../../sdk/platform/desktop-input-routing.ts";
import type { SkiaDesktopFrameReceipt } from "../../sdk/platform/renderer/skia-desktop-environment.ts";
import { createSkiaDesktopEnvironment } from "../../sdk/platform/renderer/skia-desktop-environment.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { UiKeyboard } from "../../sdk/platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../sdk/platform/ui-scheduler.ts";
import { DesktopInputRouter } from "../../sdk/system/windows/internal/desktop-input-router.ts";
import { DesktopWindowSystem } from "../../sdk/system/windows/internal/desktop-window-system.ts";
import {
  NativeDesktopValueAdapter,
  admitNativeInputBatch,
  type NativeDesktopTransport,
  type NativeGeometryValue,
  type NativeInputBatch,
} from "../../sdk/platform/native/native-desktop-value-adapter.ts";

const canvasKit = await initCanvasKit({
  locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});

const BASE = Object.freeze({
  epoch: 1n,
  firstSequence: 1n,
  lastSequence: 1n,
  timestampNanoseconds: 1n,
});

function geometry(revision: bigint, generation = 0n): NativeGeometryValue {
  return Object.freeze({
    revision,
    surfaceGeneration: generation,
    logicalWidth: 320,
    logicalHeight: 200,
    scale: 2,
    pixelWidth: 640,
    pixelHeight: 400,
  });
}

function admitted(...observations: readonly Record<string, unknown>[]): NativeInputBatch {
  return admitNativeInputBatch({
    type: "native-input-batch",
    session: 9n,
    observations: observations.map((observation, index) => ({
      ...BASE,
      firstSequence: BigInt(index + 1),
      lastSequence: BigInt(index + 1),
      ...observation,
    })),
  });
}

class Transport implements NativeDesktopTransport {
  readonly activations: Array<readonly [bigint, bigint]> = [];
  readonly acknowledgements: bigint[] = [];
  activationBackpressure = 0;
  acknowledgementBackpressure = 0;

  activateInputGeometry(revision: bigint, generation: bigint) {
    this.activations.push([revision, generation]);
    if (this.activationBackpressure-- > 0)
      return { accepted: false, reason: "backpressured" as const };
    return { accepted: true };
  }

  acknowledgeInputResync(token: bigint) {
    this.acknowledgements.push(token);
    if (this.acknowledgementBackpressure-- > 0)
      return { accepted: false, reason: "backpressured" as const };
    return { accepted: true };
  }
}

class Roots implements DesktopInputRoots {
  readonly pointers: DesktopPointerSample[] = [];
  readonly wheels: DesktopWheelSample[] = [];
  readonly order: string[];
  readonly root: DesktopInputRootReceipt;
  cancelSessions = 0;
  cancelPointers: number[] = [];
  live = true;
  onPointer: ((sample: DesktopPointerSample) => void) | null = null;

  constructor(id: WidgetId, order: string[]) {
    this.order = order;
    this.root = Object.freeze({
      rootId: id,
      role: "window",
      current: () => this.live,
      measure: () =>
        Object.freeze({
          rect: Object.freeze({
            left: 0,
            top: 0,
            right: 320,
            bottom: 200,
            width: 320,
            height: 200,
          }),
          visible: true,
          hit: (x: number, y: number) => x >= 0 && y >= 0 && x < 320 && y < 200,
          current: () => this.live,
        }),
      pointer: (sample: DesktopPointerSample) => {
        this.pointers.push(sample);
        this.onPointer?.(sample);
        return true;
      },
      pointerLeave: () => true,
      wheel: (sample: DesktopWheelSample) => {
        this.wheels.push(sample);
        return true;
      },
    });
  }

  snapshot() {
    const live = this.live;
    return Object.freeze({ roots: Object.freeze([this.root]), current: () => live && this.live });
  }

  cancelPointer(_root: DesktopInputRootReceipt, pointerId: number): void {
    this.cancelPointers.push(pointerId);
  }

  cancelSession(): () => void {
    this.order.push("cancel");
    this.cancelSessions++;
    return () => {};
  }

  onRootRetiring(_callback: (root: DesktopInputRootReceipt) => void): Dispose {
    return () => {};
  }
}

type FrameState = ReturnType<ReturnType<typeof windowSystem>["frameState"]>;

const adapterReleases: Array<() => void> = [];
afterEach(() => {
  for (const release of adapterReleases.splice(0).reverse()) release();
});

function semanticWindow(frameId: WidgetId): Window {
  let revision = 0;
  let zIndex: number | null = 0;
  let state: FrameState = {
    visible: true,
    minimized: false,
    active: false,
    closed: false,
    collapsed: false,
    maximized: false,
    attention: false,
    offDesktop: false,
    taskButtonHidden: false,
    pinned: false,
    unsaved: false,
    notResponding: false,
  };
  const facade = {
    frameId: () => frameId,
    app: () => "fixture",
    group: () => null,
    isGroupLead: () => false,
    isAlwaysOnTop: () => false,
    usesIndependentStack: () => false,
    frame: () => ({ left: 0, top: 0, width: 320, height: 200 }),
    authoredGeometry: () => ({ left: 0, top: 0, width: 320, height: 200, zIndex }),
    frameState: () => state,
    applyFrameState: (patch: Partial<FrameState>) => {
      state = { ...state, ...patch };
      const accepted = ++revision;
      return { state, revision: accepted, current: () => accepted === revision };
    },
    setGeometry: (value: { zIndex?: number | null }) => {
      if ("zIndex" in value) zIndex = value.zIndex ?? null;
      return window;
    },
    selectInputLead: () => window,
    notePointerActivation: () => {},
  };
  const window: Window = facade as unknown as Window;
  adapterReleases.push(registerWindowSystemAdapter(window, windowSystemDouble(facade)));
  return window;
}

function frameReceipt(current: () => boolean = () => true): SkiaDesktopFrameReceipt {
  return Object.freeze({
    frame: Object.freeze({
      surface: {} as SkiaDesktopFrameReceipt["frame"]["surface"],
      surfacePixels: Object.freeze({ width: 640, height: 400 }),
      geometry: Object.freeze({ width: 320, height: 200, scale: 2 }),
    }),
    current,
    damage: FULL_DAMAGE,
  });
}

function fixture(owned: Dispose[] = []) {
  const scheduler = new ManualUiScheduler();
  const order: string[] = [];
  const window = semanticWindow(41 as WidgetId);
  const roots = new Roots(windowSystem(window).frameId(), order);
  const windows = new DesktopWindowSystem(scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: () => {},
  });
  windows.register(window);
  const router = new DesktopInputRouter(roots, windows, DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE);
  const transport = new Transport();
  const adapter = new NativeDesktopValueAdapter({
    transport,
    router,
    windows,
    lineStep: () => 18,
    owned,
  });
  const dispose = () => {
    try {
      adapter.dispose();
    } catch {}
    try {
      router.dispose();
    } catch {}
    windows.dispose();
    scheduler.dispose();
  };
  return { adapter, transport, roots, windows, router, order, dispose };
}

function observe(adapter: NativeDesktopValueAdapter, revision: bigint): void {
  adapter.consumeInputBatch(admitted({ kind: 1, ...geometry(revision) }));
}

function install(
  adapter: NativeDesktopValueAdapter,
  revision: bigint,
  generation: bigint,
  order: string[],
  receipt = frameReceipt(),
) {
  return adapter.installGeometry({
    revision,
    generation,
    install: () => {
      order.push("install");
      order.push("subscriber");
      return { status: "installed", receipt };
    },
  });
}

function synchronize(
  adapter: NativeDesktopValueAdapter,
  revision: bigint,
  generation: bigint,
  token: bigint,
  focused = true,
): void {
  adapter.consumeInputBatch(
    admitted(
      { kind: 2, ...geometry(revision, generation) },
      {
        kind: 9,
        token,
        focused,
        keyboardReleased: true,
        pointerButtons: 0,
        pressedStatePolicy: 1,
        ...geometry(revision, generation),
      },
      { kind: 10, token, ...geometry(revision, generation) },
    ),
  );
}

function pointerDown(x = 10, y = 12) {
  return {
    kind: 3,
    pointerId: 1n,
    phase: 2,
    pointerType: 1,
    button: 0,
    capture: 3,
    buttons: 1,
    modifiers: 0,
    x,
    y,
    deltaX: 0,
    deltaY: 0,
    pressure: 0,
    primary: true,
    sampleCount: 1,
  } as const;
}

describe("native desktop value adapter", () => {
  test("admits one immutable closed batch and rejects values outside its finite vocabulary", () => {
    const source = {
      kind: 3,
      pointerId: 1n,
      phase: 1,
      pointerType: 1,
      button: 0xffff,
      capture: 1,
      buttons: 0,
      modifiers: 0,
      x: 4,
      y: 5,
      deltaX: 2,
      deltaY: 3,
      pressure: 0,
      primary: true,
      sampleCount: 2,
    };
    const batch = admitted(source);
    source.x = 99;
    expect(Object.isFrozen(batch)).toBe(true);
    expect(Object.isFrozen(batch.observations)).toBe(true);
    expect(Object.isFrozen(batch.observations[0])).toBe(true);
    expect(
      (batch.observations[0] as Extract<(typeof batch.observations)[number], { kind: 3 }>).x,
    ).toBe(4);
    expect(() => admitted({ ...source, phase: 99 })).toThrow("closed vocabulary");
    expect(() => admitted({ ...source, button: 7 })).toThrow("closed vocabulary");
    expect(() => admitted({ ...source, sampleCount: 0 })).toThrow("must be positive");
  });

  test("cancels old routes before installation/subscribers and retries exact activation", () => {
    const host = fixture();
    host.transport.activationBackpressure = 1;
    observe(host.adapter, 1n);
    const binding = install(host.adapter, 1n, 11n, host.order);
    expect(host.order).toEqual(["cancel", "install", "subscriber"]);
    expect(binding.current()).toBe(true);
    expect(host.transport.activations).toEqual([[1n, 11n]]);
    host.adapter.retryPendingCommands();
    expect(host.transport.activations).toEqual([
      [1n, 11n],
      [1n, 11n],
    ]);
    host.dispose();
  });

  test("wraps actual Skia frame replacement and geometry publication in shared router recovery", async () => {
    const routing = fixture();
    const scheduler = new ManualUiScheduler();
    const keyboard = new UiKeyboard();
    const text = new SkiaText(canvasKit, {});
    const initialSurface = required(
      canvasKit.MakeSurface(640, 400),
      "scripts/native/native-desktop-value-adapter.test.ts:357",
    );
    const nextSurface = required(
      canvasKit.MakeSurface(640, 400),
      "scripts/native/native-desktop-value-adapter.test.ts:358",
    );
    const skia = await createSkiaDesktopEnvironment({
      kit: canvasKit,
      frame: {
        surface: {
          ownership: "owned",
          value: initialSurface,
          dispose: () => {
            initialSurface.dispose();
          },
        },
        surfacePixels: { width: 640, height: 400 },
        geometry: { width: 320, height: 200, scale: 2 },
      },
      text: {
        ownership: "owned",
        value: text,
        dispose: () => {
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
              throw new Error(`Native adapter fixture has no link navigation: ${href}`);
            },
          },
          assets: { read: () => promiseFrom(() => new Uint8Array()) },
          fonts: { ready: async () => {} },
        },
        dispose: () => {
          scheduler.dispose();
          keyboard.dispose();
        },
      },
    });
    const order = routing.order;
    skia.environment.services.geometry.subscribe(() => order.push("subscriber"));
    const adapter = new NativeDesktopValueAdapter({
      transport: {
        activateInputGeometry: () => {
          order.push("activate");
          return { accepted: true };
        },
        acknowledgeInputResync: () => ({ accepted: true }),
      },
      router: routing.router,
      windows: routing.windows,
      lineStep: () => 18,
    });
    observe(adapter, 1n);
    const binding = adapter.installGeometry({
      revision: 1n,
      generation: 1n,
      install: () => {
        order.push("install");
        return skia.replaceFrameTarget({
          surface: {
            ownership: "owned",
            value: nextSurface,
            dispose: () => {
              nextSurface.dispose();
            },
          },
          surfacePixels: { width: 640, height: 400 },
          geometry: { width: 320, height: 200, scale: 2 },
        });
      },
    });
    expect(binding.current()).toBe(true);
    expect(order).toEqual(["cancel", "install", "subscriber", "activate"]);
    adapter.dispose();
    skia.dispose();
    routing.dispose();
  });

  test("routes pointer and wheel through the shared router only after exact resynchronization", () => {
    const host = fixture();
    observe(host.adapter, 1n);
    install(host.adapter, 1n, 1n, host.order);
    synchronize(host.adapter, 1n, 1n, 70n);
    host.adapter.consumeInputBatch(
      admitted(
        {
          kind: 3,
          pointerId: 1n,
          phase: 2,
          pointerType: 1,
          button: 0,
          capture: 2,
          buttons: 1,
          modifiers: 5,
          x: 10,
          y: 12,
          deltaX: 3,
          deltaY: 4,
          pressure: 0,
          primary: true,
          sampleCount: 3,
        },
        {
          kind: 4,
          x: 10,
          y: 12,
          deltaX: 0,
          deltaY: 2,
          unit: 2,
          modifiers: 0,
          sampleCount: 4,
        },
      ),
    );
    expect(host.roots.pointers).toHaveLength(1);
    expect(host.roots.pointers[0]).toMatchObject({
      type: "down",
      button: 0,
      buttons: 1,
      movementX: 3,
      movementY: 4,
      streamCapture: "confirmed",
      modifiers: { shift: true, ctrl: true, alt: false, meta: false },
    });
    expect(host.roots.wheels[0]).toMatchObject({ unit: "line", lineStep: 18, deltaY: 2 });
    expect(host.adapter.diagnostics()).toMatchObject({
      pointerBatches: 1,
      wheelBatches: 1,
      lastPointerMotion: { deltaX: 3, deltaY: 4, sampleCount: 3 },
      lastWheelMotion: { sampleCount: 4 },
    });
    host.dispose();
  });

  test("admitted focus gain reopens an exact live binding after an unfocused resync", () => {
    const host = fixture();
    observe(host.adapter, 1n);
    install(host.adapter, 1n, 1n, host.order);
    synchronize(host.adapter, 1n, 1n, 70n, false);
    host.adapter.consumeInputBatch(admitted(pointerDown()));
    expect(host.roots.pointers).toEqual([]);

    host.adapter.consumeInputBatch(admitted({ kind: 6, focused: true }, pointerDown()));
    expect(host.roots.pointers).toHaveLength(1);
    expect(host.roots.pointers[0]).toMatchObject({ type: "down", button: 0, buttons: 1 });
    host.dispose();
  });

  test("terminally rejects reentrant focus ingress and invalidates its in-flight admission", () => {
    const transport = new Transport();
    let capturedCurrent: (() => boolean) | null = null;
    let nestedFailure: unknown;
    let adapter!: NativeDesktopValueAdapter;
    let recoveries = 0;
    const router = {
      pointer: (_sample: DesktopPointerSample, admission: { current(): boolean }) => {
        capturedCurrent = admission.current.bind(admission);
        expect(admission.current()).toBe(true);
        try {
          adapter.consumeInputBatch(admitted({ kind: 6, focused: false }));
        } catch (error) {
          nestedFailure = error;
        }
        expect(admission.current()).toBe(false);
        return false;
      },
      wheel: () => false,
      cancelPointer: () => {},
      recoverGeometry: <T>(publish: () => T) => {
        recoveries++;
        return publish();
      },
    };
    adapter = new NativeDesktopValueAdapter({
      transport,
      router,
      windows: { deactivateDesktop: () => {} },
      lineStep: () => 18,
    });
    observe(adapter, 1n);
    install(adapter, 1n, 1n, []);
    synchronize(adapter, 1n, 1n, 1n);
    adapter.consumeInputBatch(
      admitted({
        kind: 3,
        pointerId: 1n,
        phase: 1,
        pointerType: 1,
        button: 0xffff,
        capture: 1,
        buttons: 0,
        modifiers: 0,
        x: 1,
        y: 1,
        deltaX: 0,
        deltaY: 0,
        pressure: 0,
        primary: true,
        sampleCount: 1,
      }),
    );
    const readCapturedCurrent = (): (() => boolean) | null => capturedCurrent;
    expect(readCapturedCurrent()).not.toBeNull();
    expect(required(readCapturedCurrent(), "Native admission callback missing")()).toBe(false);
    expect((nestedFailure as Error).message).toContain("not reentrant");
    expect(recoveries).toBe(2); // geometry barrier, then focus-loss cancellation
    expect(() => {
      adapter.retryPendingCommands();
    }).toThrow("disposed");
    adapter.dispose();
  });

  test("defers callback retry until an admitted down-up batch is complete", () => {
    const host = fixture();
    observe(host.adapter, 1n);
    install(host.adapter, 1n, 1n, host.order);
    synchronize(host.adapter, 1n, 1n, 1n);
    let callbacks = 0;
    host.roots.onPointer = () => {
      callbacks++;
      host.adapter.retryPendingCommands();
    };
    host.adapter.consumeInputBatch(
      admitted(
        {
          kind: 3,
          pointerId: 1n,
          phase: 2,
          pointerType: 1,
          button: 0,
          capture: 2,
          buttons: 1,
          modifiers: 0,
          x: 1,
          y: 1,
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
          capture: 4,
          buttons: 0,
          modifiers: 0,
          x: 1,
          y: 1,
          deltaX: 0,
          deltaY: 0,
          pressure: 0,
          primary: true,
          sampleCount: 1,
        },
      ),
    );
    expect(callbacks).toBe(2);
    expect(host.roots.pointers.map(({ type }) => type)).toEqual(["down", "up"]);
    expect(host.roots.cancelPointers).toHaveLength(0);
    host.dispose();
  });

  test("rejects nested batch ingress with terminal recovery instead of losing an admitted tail", () => {
    const transport = new Transport();
    let recoveries = 0;
    let deactivations = 0;
    let cleanups = 0;
    let pointerCalls = 0;
    let held = false;
    let nestedFailure: unknown;
    let admissionAfterNested = true;
    let adapter!: NativeDesktopValueAdapter;
    const router = {
      pointer: (_sample: DesktopPointerSample, admission: DesktopInputAdmission) => {
        pointerCalls++;
        held = true;
        expect(admission.current()).toBe(true);
        try {
          adapter.consumeInputBatch(
            admitted(
              { kind: 6, focused: false },
              { kind: 8, reason: 2, previousEpoch: 1n, epoch: 2n },
            ),
          );
        } catch (error) {
          nestedFailure = error;
        }
        admissionAfterNested = admission.current();
        return true;
      },
      wheel: () => false,
      cancelPointer: () => {},
      recoverGeometry: <T>(publish: () => T) => {
        recoveries++;
        held = false;
        return publish();
      },
    };
    adapter = new NativeDesktopValueAdapter({
      transport,
      router,
      windows: { deactivateDesktop: () => deactivations++ },
      lineStep: () => 18,
      owned: [() => cleanups++],
    });
    observe(adapter, 1n);
    install(adapter, 1n, 1n, []);
    synchronize(adapter, 1n, 1n, 1n);
    adapter.consumeInputBatch(
      admitted(
        {
          kind: 3,
          pointerId: 1n,
          phase: 2,
          pointerType: 1,
          button: 0,
          capture: 2,
          buttons: 1,
          modifiers: 0,
          x: 1,
          y: 1,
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
          capture: 4,
          buttons: 0,
          modifiers: 0,
          x: 1,
          y: 1,
          deltaX: 0,
          deltaY: 0,
          pressure: 0,
          primary: true,
          sampleCount: 1,
        },
      ),
    );
    expect(nestedFailure).toBeInstanceOf(Error);
    expect((nestedFailure as Error).message).toContain("not reentrant");
    expect(admissionAfterNested).toBe(false);
    expect(pointerCalls).toBe(1);
    expect(held).toBe(false);
    expect(recoveries).toBe(2); // installation barrier, then terminal recovery
    expect(deactivations).toBe(1);
    expect(cleanups).toBe(1);
    expect(() => {
      adapter.retryPendingCommands();
    }).toThrow("disposed");
  });

  test("supersession drops stale activation and resync retry intents", () => {
    const host = fixture();
    host.transport.activationBackpressure = 1;
    observe(host.adapter, 1n);
    install(host.adapter, 1n, 1n, host.order);
    observe(host.adapter, 2n);
    host.adapter.retryPendingCommands();
    expect(host.transport.activations).toEqual([[1n, 1n]]);

    install(host.adapter, 2n, 2n, host.order);
    host.transport.acknowledgementBackpressure = 1;
    host.adapter.consumeInputBatch(
      admitted(
        { kind: 2, ...geometry(2n, 2n) },
        {
          kind: 9,
          token: 4n,
          focused: true,
          keyboardReleased: true,
          pointerButtons: 0,
          pressedStatePolicy: 1,
          ...geometry(2n, 2n),
        },
      ),
    );
    // A newer exact observation supersedes the unconfirmed snapshot before retry.
    observe(host.adapter, 3n);
    host.adapter.retryPendingCommands();
    expect(host.transport.acknowledgements).toEqual([4n]);
    host.dispose();
  });

  test("focus loss plus InputLoss cancels once, and EOF without a snapshot never acknowledges", () => {
    const cleanup: string[] = [];
    const host = fixture([() => cleanup.push("first"), () => cleanup.push("second")]);
    observe(host.adapter, 1n);
    install(host.adapter, 1n, 1n, host.order);
    synchronize(host.adapter, 1n, 1n, 1n);
    const before = host.roots.cancelSessions;
    const selected = required(
      host.windows.windows()[0],
      "scripts/native/native-desktop-value-adapter.test.ts:750",
    );
    host.windows.bringToFront(selected);
    expect(windowSystem(selected).frameState().active).toBe(true);
    host.adapter.consumeInputBatch(
      admitted({ kind: 6, focused: false }, { kind: 8, reason: 2, previousEpoch: 1n, epoch: 2n }),
    );
    expect(host.roots.cancelSessions - before).toBe(1);
    expect(windowSystem(selected).frameState().active).toBe(true);
    host.adapter.handleEof();
    expect(host.roots.cancelSessions - before).toBe(1);
    expect(host.transport.acknowledgements).toHaveLength(1); // initial synchronization only
    expect(cleanup).toEqual(["second", "first"]);
    host.dispose();
  });

  test("installation failure acknowledges nothing and attempts every owned cleanup", () => {
    const cleanup: string[] = [];
    const host = fixture([
      () => {
        cleanup.push("first");
        throw new Error("first cleanup failed");
      },
      () => cleanup.push("second"),
    ]);
    observe(host.adapter, 1n);
    expect(() =>
      host.adapter.installGeometry({
        revision: 1n,
        generation: 1n,
        install: () => {
          throw new Error("geometry subscriber failed");
        },
      }),
    ).toThrow(AggregateError);
    expect(cleanup).toEqual(["second", "first"]);
    expect(host.transport.activations).toHaveLength(0);
    expect(host.transport.acknowledgements).toHaveLength(0);
    host.dispose();
  });

  test("commits terminal state before independently attempting cancellation, deactivation, and every disposer", () => {
    const order: string[] = [];
    let adapter!: NativeDesktopValueAdapter;
    adapter = new NativeDesktopValueAdapter({
      transport: new Transport(),
      router: {
        pointer: () => false,
        wheel: () => false,
        cancelPointer: () => {},
        recoverGeometry: <T>(_publish: () => T): T => {
          order.push("cancel");
          throw new Error("cancel failed");
        },
      },
      windows: {
        deactivateDesktop: () => {
          order.push("deactivate");
          adapter.handleEof();
          adapter.dispose();
          throw new Error("deactivate failed");
        },
      },
      lineStep: () => 18,
      owned: [
        () => {
          order.push("owned-first");
          throw new Error("first disposer failed");
        },
        () => {
          order.push("owned-second");
          adapter.handleEof();
          expect(() => {
            adapter.retryPendingCommands();
          }).toThrow("disposed");
          throw new Error("second disposer failed");
        },
      ],
    });

    let failure: unknown;
    try {
      adapter.handleEof();
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors.map((error) => (error as Error).message)).toEqual([
      "cancel failed",
      "deactivate failed",
      "second disposer failed",
      "first disposer failed",
    ]);
    expect(order).toEqual(["cancel", "deactivate", "owned-second", "owned-first"]);
    expect(() => {
      adapter.handleEof();
    }).not.toThrow();
    expect(() => {
      adapter.dispose();
    }).not.toThrow();
    expect(() => {
      adapter.consumeInputBatch(admitted({ kind: 6, focused: false }));
    }).toThrow("disposed");
  });

  test("terminally cleans transferred ownership when activation throws after installation", () => {
    const cleanup: string[] = [];
    const host = fixture([() => cleanup.push("owned")]);
    observe(host.adapter, 1n);
    host.transport.activateInputGeometry = () => {
      throw new Error("activation transport failed");
    };
    expect(() => install(host.adapter, 1n, 1n, host.order)).toThrow("activation transport failed");
    expect(cleanup).toEqual(["owned"]);
    expect(() => {
      host.adapter.retryPendingCommands();
    }).toThrow("disposed");
    host.dispose();
  });

  test("does not commit an installed binding after reentrant geometry supersession", () => {
    const transport = new Transport();
    const cleanup: string[] = [];
    let adapter!: NativeDesktopValueAdapter;
    const router = {
      pointer: () => false,
      wheel: () => false,
      cancelPointer: () => {},
      recoverGeometry: <T>(publish: () => T) => publish(),
    };
    adapter = new NativeDesktopValueAdapter({
      transport,
      router,
      windows: { deactivateDesktop: () => {} },
      lineStep: () => 18,
      owned: [() => cleanup.push("owned")],
    });
    observe(adapter, 1n);
    expect(() =>
      adapter.installGeometry({
        revision: 1n,
        generation: 1n,
        install: () => {
          adapter.consumeInputBatch(admitted({ kind: 1, ...geometry(2n) }));
          return { status: "installed", receipt: frameReceipt() };
        },
      }),
    ).toThrow("superseded");
    expect(transport.activations).toHaveLength(0);
    expect(cleanup).toEqual(["owned"]);
    expect(() => {
      adapter.retryPendingCommands();
    }).toThrow("disposed");
  });

  test("cannot resurrect geometry after reentrant disposal during publication", () => {
    const transport = new Transport();
    const cleanup: string[] = [];
    let adapter!: NativeDesktopValueAdapter;
    adapter = new NativeDesktopValueAdapter({
      transport,
      router: {
        pointer: () => false,
        wheel: () => false,
        cancelPointer: () => {},
        recoverGeometry: <T>(publish: () => T) => publish(),
      },
      windows: { deactivateDesktop: () => {} },
      lineStep: () => 18,
      owned: [() => cleanup.push("owned")],
    });
    observe(adapter, 1n);
    expect(() =>
      adapter.installGeometry({
        revision: 1n,
        generation: 1n,
        install: () => {
          adapter.dispose();
          return { status: "installed", receipt: frameReceipt() };
        },
      }),
    ).toThrow("disposed during installation");
    expect(transport.activations).toHaveLength(0);
    expect(cleanup).toEqual(["owned"]);
    expect(() => {
      adapter.dispose();
    }).not.toThrow();
  });

  test("stops a leased batch when pointer delivery disposes reentrantly", () => {
    const transport = new Transport();
    let pointerCalls = 0;
    let adapter!: NativeDesktopValueAdapter;
    adapter = new NativeDesktopValueAdapter({
      transport,
      router: {
        pointer: () => {
          pointerCalls++;
          adapter.dispose();
          return true;
        },
        wheel: () => false,
        cancelPointer: () => {},
        recoverGeometry: <T>(publish: () => T) => publish(),
      },
      windows: { deactivateDesktop: () => {} },
      lineStep: () => 18,
    });
    observe(adapter, 1n);
    install(adapter, 1n, 1n, []);
    synchronize(adapter, 1n, 1n, 1n);
    adapter.consumeInputBatch(
      admitted(
        {
          kind: 3,
          pointerId: 1n,
          phase: 1,
          pointerType: 1,
          button: 0xffff,
          capture: 1,
          buttons: 0,
          modifiers: 0,
          x: 1,
          y: 1,
          deltaX: 0,
          deltaY: 0,
          pressure: 0,
          primary: true,
          sampleCount: 1,
        },
        {
          kind: 5,
          phase: 1,
          location: 0,
          scancode: 4,
          keycode: 97,
          raw: 4,
          modifiers: 0,
          repeat: false,
        },
      ),
    );
    expect(pointerCalls).toBe(1);
    expect(adapter.diagnostics().keyObservationsUnavailable).toBe(0);
  });

  test("does not deliver wheel input after line policy disposes the adapter", () => {
    const transport = new Transport();
    let wheelCalls = 0;
    let adapter!: NativeDesktopValueAdapter;
    adapter = new NativeDesktopValueAdapter({
      transport,
      router: {
        pointer: () => false,
        wheel: () => {
          wheelCalls++;
          return true;
        },
        cancelPointer: () => {},
        recoverGeometry: <T>(publish: () => T) => publish(),
      },
      windows: { deactivateDesktop: () => {} },
      lineStep: () => {
        adapter.dispose();
        return 18;
      },
    });
    observe(adapter, 1n);
    install(adapter, 1n, 1n, []);
    synchronize(adapter, 1n, 1n, 1n);
    adapter.consumeInputBatch(
      admitted({
        kind: 4,
        x: 1,
        y: 1,
        deltaX: 0,
        deltaY: 1,
        unit: 2,
        modifiers: 0,
        sampleCount: 1,
      }),
    );
    expect(wheelCalls).toBe(0);
    expect(adapter.diagnostics().wheelBatches).toBe(0);
  });

  test("key values remain finite diagnostics and are never translated or dispatched", () => {
    const host = fixture();
    observe(host.adapter, 1n);
    install(host.adapter, 1n, 1n, host.order);
    synchronize(host.adapter, 1n, 1n, 1n);
    host.adapter.consumeInputBatch(
      admitted({
        kind: 5,
        phase: 1,
        location: 0,
        scancode: 4,
        keycode: 97,
        raw: 4,
        modifiers: 0,
        repeat: false,
      }),
    );
    expect(host.adapter.diagnostics().keyObservationsUnavailable).toBe(1);
    host.dispose();
  });

  test("admits and delivers native pinch wheel observations without querying lineStep", () => {
    const host = fixture();
    let lineStepCalls = 0;
    const adapter = new NativeDesktopValueAdapter({
      transport: host.transport,
      router: host.router,
      windows: { deactivateDesktop: () => {} },
      lineStep: () => {
        lineStepCalls++;
        return 18;
      },
    });
    observe(adapter, 1n);
    install(adapter, 1n, 1n, host.order);
    synchronize(adapter, 1n, 1n, 1n);
    const deltaY = -100 * Math.log(1.25);
    adapter.consumeInputBatch(
      admitted({
        kind: 4,
        x: 24,
        y: 36,
        deltaX: 0,
        deltaY,
        unit: 1,
        modifiers: 0,
        sampleCount: 1,
        pinch: true,
      }),
    );
    expect(lineStepCalls).toBe(0);
    expect(host.roots.wheels).toHaveLength(1);
    expect(host.roots.wheels[0]).toEqual({
      x: 24,
      y: 36,
      deltaX: 0,
      deltaY,
      unit: "pixel",
      pinch: true,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    expect(host.roots.wheels[0]?.lineStep).toBeUndefined();
    adapter.dispose();
    host.dispose();
  });

  test("rejects malformed pinch wheel observations", () => {
    expect(() =>
      admitted({
        kind: 4,
        x: 1,
        y: 2,
        deltaX: 0,
        deltaY: -10,
        unit: 2,
        modifiers: 0,
        sampleCount: 1,
        pinch: true,
      }),
    ).toThrow(TypeError);
    expect(() =>
      admitted({
        kind: 4,
        x: 1,
        y: 2,
        deltaX: 1,
        deltaY: -10,
        unit: 1,
        modifiers: 0,
        sampleCount: 1,
        pinch: true,
      }),
    ).toThrow(TypeError);
    expect(() =>
      admitted({
        kind: 4,
        x: 1,
        y: 2,
        deltaX: 0,
        deltaY: -10,
        unit: 1,
        modifiers: 0,
        sampleCount: 1,
        pinch: 1,
      }),
    ).toThrow(TypeError);
  });
});
