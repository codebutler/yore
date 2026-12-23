import { fixturePromise } from "../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { Canvas, type Widget, Window } from "../gui/toolkit.ts";
import { RecordingRenderer, type WidgetId } from "../gui/widget-kernel.ts";
import { bindLifecycleHost } from "../platform/lifecycle.ts";
import { RemoteDesktopSurface } from "./remote-desktop-surface.ts";
import type {
  DesktopPointerSample,
  RemoteDesktopConnection,
  RemoteDesktopConnectionExtensions,
  RemoteDesktopDirectory,
  RemoteFrame,
  RemoteHost,
} from "./remote-desktop.ts";

test("a disposed viewer cancels pending approval and closes a late connection", async () => {
  const releaseLifecycle = bindLifecycleHost({
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    onUnhandledRejection: () => () => {},
  });
  try {
    const key = "a".repeat(64);
    const host: RemoteHost = { name: "Host", pubkey: key, peerId: "peer", lastSeen: Date.now() };
    let signal: AbortSignal | undefined;
    let finish: ((connection: RemoteDesktopConnection) => void) | undefined;
    let requests = 0;
    let closes = 0;
    let releases = 0;
    const directory = {
      onHosts(listener: (hosts: readonly RemoteHost[]) => void) {
        listener([host]);
        return () => {};
      },
      connect(
        _host: RemoteHost,
        _frame: unknown,
        _close: unknown,
        _grant: unknown,
        _invite: unknown,
        pending: AbortSignal,
      ) {
        requests++;
        signal = pending;
        return new Promise<RemoteDesktopConnection>((resolve) => {
          finish = resolve;
        });
      },
    } as unknown as RemoteDesktopDirectory;
    const connection = {
      close: () => {
        closes++;
      },
    } as unknown as RemoteDesktopConnection;
    const statuses: string[] = [];
    const surface = new RemoteDesktopSurface(new Window(), key, undefined, () =>
      fixturePromise(() => ({
        directory,
        release: () => releases++,
      })),
    ).onStatus((text) => statuses.push(text));
    surface.connect();
    surface.connect();
    await Promise.resolve();
    expect(requests).toBe(1);
    expect(statuses).toEqual([
      "Waiting for this desktop to advertise on YoreNet…",
      "Looking for this desktop on YoreNet…",
      "Asking Host to share…",
    ]);
    surface.dispose();
    expect(signal?.aborted).toBe(true);
    expect(releases).toBe(1);
    finish?.(connection);
    await Promise.resolve();
    await Promise.resolve();
    expect(closes).toBe(1);
  } finally {
    releaseLifecycle();
  }
});

test("pointer-locked viewer forwards relative movementX/movementY and releases lock on Escape", async () => {
  const releaseLifecycle = bindLifecycleHost({
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    onUnhandledRejection: () => () => {},
  });
  const key = "c".repeat(64);
  const host: RemoteHost = { name: "GameHost", pubkey: key, peerId: "peer", lastSeen: Date.now() };
  let onFrame: ((frame: RemoteFrame) => void) | undefined;
  let onGrant: ((control: boolean) => void) | undefined;
  let extensions: RemoteDesktopConnectionExtensions | undefined;
  const sentPointers: DesktopPointerSample[] = [];
  const reportedLocks: boolean[] = [];
  const directory = {
    onHosts(listener: (hosts: readonly RemoteHost[]) => void) {
      listener([host]);
      return () => {};
    },
    connect(
      _host: RemoteHost,
      frame: (f: RemoteFrame) => void,
      _close: unknown,
      grant: (control: boolean) => void,
      _invite: unknown,
      _signal: AbortSignal,
      ext?: RemoteDesktopConnectionExtensions,
    ) {
      onFrame = frame;
      onGrant = grant;
      extensions = ext;
      return Promise.resolve({
        close() {},
        releaseControl() {},
        pointer(sample: DesktopPointerSample) {
          sentPointers.push(sample);
        },
        reportPointerLock(locked: boolean) {
          reportedLocks.push(locked);
        },
      } as unknown as RemoteDesktopConnection);
    },
  } as unknown as RemoteDesktopDirectory;

  const owner = new Window();
  owner.isSuspended = () => false;
  const surface = new RemoteDesktopSurface(owner, key, undefined, () =>
    fixturePromise(() => ({ directory, release: () => {} })),
  );
  owner.child(surface);
  const renderer = new RecordingRenderer();
  const mounted = owner.mount(renderer, "rd-ptrlock");
  let controlLostCount = 0;
  surface.onControlLost(() => {
    controlLostCount++;
  });
  try {
    surface.connect();
    await Promise.resolve();
    await Promise.resolve();
    onFrame?.({
      pixels: { width: 100, height: 100, data: new Uint8ClampedArray(100 * 100 * 4) },
      logicalWidth: 100,
      logicalHeight: 100,
      number: 1,
    });
    onGrant?.(true);

    // Find the mounted Canvas widget id in the mounted tree.
    const findCanvas = (node: {
      id: WidgetId;
      kind: string;
      children: readonly { id: WidgetId; kind: string; children: readonly never[] }[];
    }): WidgetId | null => {
      if (node.kind === "canvas") return node.id;
      for (const child of node.children) {
        const found = findCanvas(child);
        if (found !== null) return found;
      }
      return null;
    };
    const root = renderer.mounts[0]?.root;
    const canvasId = root ? findCanvas(root as never) : null;
    expect(canvasId).not.toBeNull();
    if (canvasId === null) throw new Error("expected canvas");

    // A picture does not cover the notice that says why none comes.
    const canvas = (node: Widget): Canvas[] =>
      node instanceof Canvas ? [node] : node.childNodes.flatMap(canvas);
    const seen = () => canvas(surface).map((each) => each.getOpacity());
    extensions?.onWaits?.({ waits: true, question: 1, refused: false });
    expect(seen()).toEqual([0]);
    extensions?.onWaits?.({ waits: false, question: null, refused: false });
    expect(seen()).toEqual([1]);

    // Host requests pointer lock -> viewer Canvas requests pointer lock -> viewer reports locked.
    extensions?.onPointerLockRequest?.(true);
    renderer.emit({ type: "canvas-pointer-lock", id: canvasId, locked: true });
    expect(surface.pointerLocked).toBe(true);
    expect(reportedLocks).toEqual([true]);

    // While pointer-locked, pointer moves forward movementX/movementY even outside letterbox bounds.
    renderer.emit({
      type: "pointer",
      id: canvasId,
      phase: "move",
      pointerId: 1,
      pointerType: "mouse",
      button: -1,
      buttons: 0,
      primary: true,
      pressure: 0,
      clientX: -50,
      clientY: -50,
      bounds: { left: 0, top: 0, width: 200, height: 100 },
      movementX: 17,
      movementY: -11,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    expect(sentPointers).toHaveLength(1);
    expect(sentPointers[0]?.movementX).toBe(17);
    expect(sentPointers[0]?.movementY).toBe(-11);

    // Pressing Escape while pointer-locked exits lock without losing control focus.
    renderer.emit({
      type: "key",
      id: canvasId,
      kind: "down",
      key: "Escape",
      code: "Escape",
      keyCode: 27,
      location: 0,
      repeat: false,
      composing: false,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    expect(surface.pointerLocked).toBe(false);
    expect(reportedLocks).toEqual([true, false]);
    expect(controlLostCount).toBe(0);

    // A second Escape releases control focus as usual.
    renderer.emit({
      type: "key",
      id: canvasId,
      kind: "down",
      key: "Escape",
      code: "Escape",
      keyCode: 27,
      location: 0,
      repeat: false,
      composing: false,
      modifiers: { shift: false, alt: false, ctrl: false, meta: false },
    });
    expect(controlLostCount).toBe(1);
  } finally {
    try {
      mounted.dispose();
    } finally {
      releaseLifecycle();
    }
  }
});
