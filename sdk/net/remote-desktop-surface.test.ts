import { fixturePromise } from "../std/testing/promise.ts";
import { expect, spyOn, test } from "bun:test";
import { Command } from "../gui/commands.ts";
import { recordingEnvironment } from "../gui/test-environment.ts";
import { Canvas, type Widget, Window } from "../gui/toolkit.ts";
import { RecordingRenderer, type WidgetId } from "../gui/widget-kernel.ts";
import { bindLifecycleHost } from "../platform/lifecycle.ts";
import { bindTestStorage } from "../platform/storage-test-fixture.ts";
import type { KeyInput } from "../platform/keyboard.ts";
import { RemoteDesktopSurface } from "./remote-desktop-surface.ts";
import type {
  DesktopKeySample,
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
  const sentKeys: DesktopKeySample[] = [];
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
        key(sample: DesktopKeySample) {
          sentKeys.push(sample);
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
    expect(sentKeys).toEqual([]);

    // The next Escape is the host's, as any other key.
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
    expect(controlLostCount).toBe(0);
    expect(sentKeys.map(({ kind, key }) => [kind, key])).toEqual([["down", "Escape"]]);
  } finally {
    try {
      mounted.dispose();
    } finally {
      releaseLifecycle();
    }
  }
});

/** A controlled picture in a shown window with a toolbar, on a keyboard whose
 *  stack the desktop's own shortcuts are on. */
async function controlled(toolbar: boolean) {
  const releaseLifecycle = bindLifecycleHost({
    isPageHidden: () => false,
    onPageHide: () => () => {},
    onVisibilityChange: () => () => {},
    onUnhandledRejection: () => () => {},
  });
  const releaseStorage = bindTestStorage(new Map());
  const host = recordingEnvironment(800);
  host.renderer.focusOutcome = "confirmed";
  const key = "d".repeat(64);
  const remote: RemoteHost = { name: "Office", pubkey: key, peerId: "peer", lastSeen: Date.now() };
  let onGrant: ((control: boolean) => void) | undefined;
  let extensions: RemoteDesktopConnectionExtensions | undefined;
  const dismissed: number[] = [];
  const sent: string[] = [];
  const statuses: string[] = [];
  const directory = {
    onHosts(listener: (hosts: readonly RemoteHost[]) => void) {
      listener([remote]);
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
      extensions = ext;
      onGrant = grant;
      frame({
        pixels: { width: 10, height: 10, data: new Uint8ClampedArray(400) },
        logicalWidth: 10,
        logicalHeight: 10,
        number: 1,
      });
      return Promise.resolve({
        close() {},
        releaseControl() {},
        key: (sample: DesktopKeySample) => sent.push(`${sample.kind} ${sample.key}`),
        dismiss: (question: number) => dismissed.push(question) > 0,
      } as unknown as RemoteDesktopConnection);
    },
  } as unknown as RemoteDesktopDirectory;
  const owner = new Window({ frame: { name: "remote-keys" } });
  owner.isSuspended = () => false;
  owner.addCommand(new Command("gone", "Gone").icon("close").enabled(false));
  owner.addCommand(new Command("control", "Release control").icon("cursor-minimal"));
  if (toolbar) owner.toolbar(["gone", "control"], { id: "main" });
  const surface = new RemoteDesktopSurface(owner, key, undefined, () =>
    fixturePromise(() => ({ directory, release: () => {} })),
  ).onStatus((text) => statuses.push(text));
  owner.child(surface);
  host.environment.mount(owner);
  owner.visible(true).activate();
  surface.connect();
  await Promise.resolve();
  await Promise.resolve();
  onGrant?.(true);

  const kinds = new Map<WidgetId, string>();
  const visit = (node: { id: WidgetId; kind: string; children: readonly unknown[] }) => {
    kinds.set(node.id, node.kind);
    for (const child of node.children) visit(child as typeof node);
  };
  const mounted = host.renderer.mounts.at(-1);
  if (!mounted) throw new Error("expected a mounted window");
  visit(mounted.root);
  const canvas = [...kinds].find(([, kind]) => kind === "canvas")?.[0];
  if (canvas === undefined) throw new Error("expected the picture's canvas");

  const desktop: string[] = [];
  const press = (
    name: string,
    kind: "down" | "up" = "down",
    held: { ctrl?: boolean; alt?: boolean } = {},
  ) => {
    host.keyboard.dispatch({
      kind,
      key: name,
      code: name,
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: false,
      alt: held.alt ?? false,
      ctrl: held.ctrl ?? false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    } satisfies KeyInput);
  };
  host.keyboard.push("desktop-shortcut", (event) => {
    if (event.kind === "down") desktop.push(event.key);
    return false;
  });
  return {
    host,
    owner,
    surface,
    canvas,
    kinds,
    sent,
    statuses,
    desktop,
    press,
    focus: () => {
      mounted.inputs.observeFocus({ id: canvas, focused: true });
    },
    grant: (control: boolean) => onGrant?.(control),
    waits: (question: number | null) =>
      extensions?.onWaits?.({ waits: true, question, refused: false }),
    dismissed,
    focused: () => host.renderer.focusRequests.at(-1)?.id ?? null,
    dispose() {
      host.environment.dispose();
      releaseStorage();
      releaseLifecycle();
    },
  };
}

test("a controlled picture with the focus sends every key before the desktop sees it", async () => {
  const s = await controlled(true);
  try {
    s.press("Escape");
    s.press("Escape", "up");
    expect([s.sent, s.desktop]).toEqual([[], ["Escape"]]);

    s.focus();
    expect(s.statuses.at(-1)).toContain("Ctrl+Alt+Home returns the keyboard");
    for (const key of ["Escape", "Tab", "F2"]) {
      s.press(key);
      s.press(key, "up");
    }
    s.press("ArrowRight", "down", { ctrl: true, alt: true });
    expect(s.sent).toEqual([
      "down Escape",
      "up Escape",
      "down Tab",
      "up Tab",
      "down F2",
      "up F2",
      "down ArrowRight",
    ]);
    expect(s.desktop).toEqual(["Escape"]);

    // Without control they are the desktop's again.
    s.grant(false);
    expect(s.statuses.at(-1)).not.toContain("Ctrl+Alt+Home");
    s.press("Escape");
    expect(s.desktop).toEqual(["Escape", "Escape"]);
  } finally {
    s.dispose();
  }
});

test("what opens over the picture is asked for Escape before the host", async () => {
  const s = await controlled(true);
  try {
    s.focus();
    const closed: string[] = [];
    const off = s.host.keyboard.push("yore-dialog", (event) => {
      closed.push(event.key);
      return true;
    });
    s.press("Escape");
    off();
    expect([closed, s.sent]).toEqual([["Escape"], []]);
  } finally {
    s.dispose();
  }
});

test("Ctrl+Alt+Home gives the keyboard to the toolbar and leaves no key held there", async () => {
  const s = await controlled(true);
  try {
    s.focus();
    s.press("Control", "down", { ctrl: true });
    s.press("Alt", "down", { ctrl: true, alt: true });
    s.press("Home", "down", { ctrl: true, alt: true });
    expect(s.sent).toEqual(["down Control", "down Alt", "up Control", "up Alt"]);
    const target = s.focused();
    // The first command that can run, not the disabled one before it.
    expect(target === null ? null : s.kinds.get(target)).toBe("button");
    expect(s.surface.controlling).toBe(true);
    expect(s.statuses.at(-1)).not.toContain("Ctrl+Alt+Home");
    s.press("Escape");
    expect(s.desktop).toEqual(["Escape"]);
  } finally {
    s.dispose();
  }
});

test("Ctrl+Alt+Home leaves the picture where no toolbar shows", async () => {
  const s = await controlled(false);
  try {
    s.focus();
    s.press("Home", "down", { ctrl: true, alt: true });
    expect(s.focused()).toBeNull();
    s.press("a");
    expect([s.sent, s.desktop]).toEqual([[], ["a"]]);
  } finally {
    s.dispose();
  }
});

test("Escape cancels the host's question from its notice, once it could be read", async () => {
  const s = await controlled(true);
  let now = 5000;
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  try {
    s.focus();
    s.waits(7);
    s.press("Escape");
    expect(s.dismissed).toEqual([]);
    now += 1000;
    s.press("Escape");
    expect([s.dismissed, s.sent]).toEqual([[7], []]);
  } finally {
    clock.mockRestore();
    s.dispose();
  }
});
