import { registerWindowSystemAdapter } from "../../../gui/internal/window-system-adapters.ts";
import { windowSystemDouble } from "../../../gui/internal/testing/window-system-double.ts";
import { afterEach, describe, expect, test } from "bun:test";
import type { Window } from "../../../gui/toolkit.ts";
import type {
  DesktopInputAdmission,
  DesktopInputFrameReceipt,
  DesktopKeyboardIngress,
  DesktopKeySample,
  DesktopInputRootReceipt,
  DesktopInputRootSnapshot,
  DesktopInputRoots,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../../../platform/desktop-input-routing.ts";
import { DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE } from "../../../platform/desktop-input-routing.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";
import type { Rect, WidgetId } from "../../../platform/renderer/types.ts";
import { grabDesktopInput } from "../../../platform/desktop-input-grab.ts";
import { UiKeyboard } from "../../../platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../../../platform/ui-scheduler.ts";
import { DesktopInputRouter } from "./desktop-input-router.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";

const admitted: DesktopInputAdmission = { current: () => true };
const modifiers = Object.freeze({ shift: false, alt: false, ctrl: false, meta: false });

function keySample(
  code: string,
  kind: DesktopKeySample["kind"] = "down",
  repeat = false,
): DesktopKeySample {
  return {
    kind,
    key: code === "Space" ? " " : code,
    code,
    keyCode: code === "Space" ? 32 : code.charCodeAt(code.length - 1) || 0,
    location: 0,
    repeat,
    composing: false,
    modifiers,
  };
}

function keyInput(sample: DesktopKeySample): KeyInput {
  return {
    ...sample,
    ...sample.modifiers,
    inText: false,
    preventDefault() {},
    stopPropagation() {},
    consume() {},
  };
}

function uiKeyboardIngress(keyboard: UiKeyboard): DesktopKeyboardIngress {
  return {
    dispatch: (sample, source) => keyboard.dispatch(keyInput(sample), undefined, source),
    captureCancellation: (source) => keyboard.captureCancellation(source),
  };
}

interface FakeRoot {
  readonly receipt: DesktopInputRootReceipt;
  readonly pointers: DesktopPointerSample[];
  readonly wheels: DesktopWheelSample[];
  readonly leaves: number[];
  readonly cancellations: number[];
  rect: Rect;
  visible: boolean;
  state: "live" | "retiring" | "retired";
  onMeasure?: () => void;
  onHit?: (x: number, y: number) => boolean;
  onPointer?: (sample: DesktopPointerSample) => void;
  onCancel?: (pointerId: number) => void;
}

class FakeInputRoots implements DesktopInputRoots {
  readonly #roots: FakeRoot[] = [];
  readonly #records = new WeakMap<DesktopInputRootReceipt, FakeRoot>();
  readonly #retiring = new Set<(root: DesktopInputRootReceipt) => void>();
  readonly sessionCancellations: DesktopInputRootReceipt[][] = [];
  onSessionCancel?: () => void;
  #revision = 0;

  add(rootId: WidgetId, rect: Rect, role: "window" | "surface" = "window"): FakeRoot {
    const root: FakeRoot = {
      receipt: null as unknown as DesktopInputRootReceipt,
      pointers: [],
      wheels: [],
      leaves: [],
      cancellations: [],
      rect,
      visible: true,
      state: "live",
    };
    root.receipt = {
      rootId,
      role,
      current: () => root.state === "live",
      measure: () => {
        if (root.state !== "live") throw new Error("root is retired");
        root.onMeasure?.();
        const revision = this.#revision;
        const rect = root.rect;
        const visible = root.visible;
        const frame: DesktopInputFrameReceipt = {
          rect,
          visible,
          hit: (x, y) => root.onHit?.(x, y) ?? true,
          current: () =>
            root.state === "live" &&
            this.#revision === revision &&
            root.rect === rect &&
            root.visible === visible,
        };
        return frame;
      },
      pointer: (sample: DesktopPointerSample) => {
        if (root.state !== "live") return false;
        root.pointers.push(sample);
        root.onPointer?.(sample);
        return true;
      },
      pointerLeave: (pointerId: number) => {
        if (root.state !== "live") return false;
        root.leaves.push(pointerId);
        return true;
      },
      wheel: (sample: DesktopWheelSample) => {
        if (root.state !== "live") return false;
        root.wheels.push(sample);
        return true;
      },
    };
    this.#roots.unshift(root);
    this.#records.set(root.receipt, root);
    this.#revision++;
    return root;
  }

  change(root: FakeRoot, changes: Partial<Pick<FakeRoot, "rect" | "visible">>): void {
    Object.assign(root, changes);
    this.#revision++;
  }

  snapshot(): DesktopInputRootSnapshot {
    const revision = this.#revision;
    return {
      roots: this.#roots.filter((root) => root.state === "live").map((root) => root.receipt),
      current: () => this.#revision === revision,
    };
  }

  cancelPointer(receipt: DesktopInputRootReceipt, pointerId: number): void {
    const root = this.#records.get(receipt);
    if (!root || root.state === "retired") return;
    root.cancellations.push(pointerId);
    root.onCancel?.(pointerId);
  }

  cancelSession(receipts: readonly DesktopInputRootReceipt[]): () => void {
    this.sessionCancellations.push([...receipts]);
    this.onSessionCancel?.();
    return () => {};
  }

  onRootRetiring(callback: (root: DesktopInputRootReceipt) => void): () => void {
    this.#retiring.add(callback);
    return () => this.#retiring.delete(callback);
  }

  retire(root: FakeRoot): void {
    root.state = "retiring";
    this.#revision++;
    const failures: unknown[] = [];
    for (const callback of Array.from(this.#retiring))
      try {
        callback(root.receipt);
      } catch (error) {
        failures.push(error);
      }
    root.state = "retired";
    this.#revision++;
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures);
  }
}

type FrameState = ReturnType<Window["frameState"]>;

const adapterReleases: Array<() => void> = [];
afterEach(() => {
  for (const release of adapterReleases.splice(0).reverse()) release();
});

function fakeWindow(frameId: WidgetId, app: string) {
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
  };
  const hooks: {
    apply?: (patch: Partial<FrameState>) => void;
    geometry?: () => void;
  } = {};
  const facade = {
    _presentationAlive: () => true,
    frameId: () => frameId,
    app: () => app,
    group: () => null,
    isGroupLead: () => false,
    isAlwaysOnTop: () => false,
    usesIndependentStack: () => false,
    frame: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    authoredGeometry: () => ({ left: null, top: null, width: null, height: null, zIndex }),
    frameState: () => state,
    captureFrameTransition: () => {
      const accepted = revision;
      return { state, current: () => accepted === revision };
    },
    applyFrameState: (patch: Partial<FrameState>) => {
      state = { ...state, ...patch };
      const accepted = ++revision;
      hooks.apply?.(patch);
      return { state, revision: accepted, current: () => accepted === revision };
    },
    setGeometry: (geometry: { zIndex?: number | null }) => {
      if ("zIndex" in geometry) zIndex = geometry.zIndex ?? null;
      hooks.geometry?.();
      return window;
    },
    selectInputLead: () => window,
    notePointerActivation: () => {},
    releaseInputFocus: () => window,
    blockTitlePress: () => () => {},
  };
  const window: Window = facade as unknown as Window;
  adapterReleases.push(registerWindowSystemAdapter(window, windowSystemDouble(facade)));
  return { window, hooks };
}

function rect(left: number, top: number, width: number, height: number): Rect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function fixture(keyboard: DesktopKeyboardIngress = DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE) {
  const scheduler = new ManualUiScheduler();
  const roots = new FakeInputRoots();
  const system = new DesktopWindowSystem(scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: () => {},
  });
  const router = new DesktopInputRouter(roots, system, keyboard);
  const add = (id: number, app: string, bounds: Rect) => {
    const root = roots.add(id as WidgetId, bounds);
    const semantic = fakeWindow(id as WidgetId, app);
    const registration = system.register(semantic.window);
    return { root, ...semantic, registration };
  };
  const dispose = () => {
    router.dispose();
    system.dispose();
    scheduler.dispose();
  };
  return { roots, system, router, add, dispose };
}

describe("DesktopInputRouter", () => {
  test("shell surfaces route above windows without activating them; unregistered windows remain excluded", () => {
    const host = fixture();
    const app = host.add(1, "app", rect(0, 0, 100, 100));
    host.system.bringToFront(app.window);
    const shell = host.roots.add(2 as WidgetId, rect(0, 0, 100, 30), "surface");
    const unknown = host.roots.add(3 as WidgetId, rect(0, 0, 100, 100));
    host.router.pointer({ type: "down", x: 5, y: 5, button: 0, buttons: 1 }, admitted);
    host.router.pointer({ type: "up", x: 5, y: 60, button: 0, buttons: 0 }, admitted);
    expect(shell.pointers.map((sample) => sample.type)).toEqual(["down", "up"]);
    expect(app.root.pointers).toHaveLength(0);
    expect(unknown.pointers).toHaveLength(0);
    expect(app.window.frameState().active).toBe(true);
    host.router.pointer({ type: "down", x: 5, y: 60, button: 0, buttons: 1 }, admitted);
    expect(app.root.pointers).toHaveLength(1);
    host.dispose();
  });

  test("a mode that has the pointer keeps it from every window, but not a press begun before it", () => {
    const host = fixture();
    const app = host.add(1, "app", rect(0, 0, 100, 100));
    const card = host.roots.add(2 as WidgetId, rect(0, 0, 100, 100), "surface");
    card.onHit = (x) => x < 20;
    const at = (type: "move" | "down" | "up", x: number) =>
      host.router.pointer({ type, x, y: 50, button: 0, buttons: type === "up" ? 0 : 1 }, admitted);
    at("down", 50);
    const release = grabDesktopInput({
      pointer: (sample) => (sample.x < 20 ? "own" : "take"),
      wheel: () => "take",
    });
    try {
      at("up", 50);
      expect(app.root.pointers.map((sample) => sample.type)).toEqual(["down", "up"]);
      at("down", 50);
      at("up", 50);
      host.router.wheel({ x: 50, y: 50, deltaX: 0, deltaY: 10 }, admitted);
      expect(app.root.pointers).toHaveLength(2);
      expect(app.root.wheels).toHaveLength(0);
      at("down", 5);
      expect(card.pointers.map((sample) => sample.type)).toEqual(["down"]);
      at("up", 5);
      expect(() => grabDesktopInput({ pointer: () => "own", wheel: () => "own" })).toThrow();
    } finally {
      release();
    }
    at("down", 50);
    expect(app.root.pointers).toHaveLength(3);
    host.dispose();
  });

  test("a lifted touch leaves the root it pressed; a mouse release keeps hovering", () => {
    const host = fixture();
    const app = host.add(1, "app", rect(0, 0, 100, 100));
    const touch = { pointerId: 2, pointerType: "touch" } as const;
    host.router.pointer({ type: "down", x: 5, y: 5, button: 0, buttons: 1, ...touch }, admitted);
    host.router.pointer({ type: "up", x: 5, y: 5, button: 0, buttons: 0, ...touch }, admitted);
    expect(app.root.pointers.map((sample) => sample.type)).toEqual(["down", "up"]);
    expect(app.root.leaves).toEqual([2]);
    host.router.pointer({ type: "down", x: 5, y: 5, button: 0, buttons: 1 }, admitted);
    host.router.pointer({ type: "up", x: 5, y: 5, button: 0, buttons: 0 }, admitted);
    expect(app.root.leaves).toEqual([2]);
    host.dispose();
  });

  test("a transparent surface passes outside-child input through to the window below", () => {
    const host = fixture();
    const app = host.add(1, "app", rect(0, 0, 100, 100));
    const overlay = host.roots.add(2 as WidgetId, rect(0, 0, 100, 100), "surface");
    overlay.onHit = (x, y) => x < 20 && y < 20;

    host.router.pointer({ type: "down", x: 50, y: 50, button: 0, buttons: 1 }, admitted);
    host.router.pointer({ type: "up", x: 50, y: 50, button: 0, buttons: 0 }, admitted);
    expect(app.root.pointers.map((sample) => sample.type)).toEqual(["down", "up"]);
    expect(overlay.pointers).toHaveLength(0);

    host.router.pointer({ type: "down", x: 5, y: 5, button: 0, buttons: 1 }, admitted);
    expect(overlay.pointers.map((sample) => sample.type)).toEqual(["down"]);
    host.dispose();
  });

  test("key validates admission and delegates exactly once without router sequence state", () => {
    const result = Object.freeze({ nativeDefault: "suppress", propagation: "stop" } as const);
    const samples: DesktopKeySample[] = [];
    const keyboard: DesktopKeyboardIngress = {
      dispatch: (sample) => {
        samples.push(sample);
        return result;
      },
      captureCancellation: () => ({ finish() {} }),
    };
    const host = fixture(keyboard);
    const sample = keySample("KeyA");

    expect(host.router.key(sample, admitted)).toBe(result);
    expect(host.router.key(keySample("KeyB"), { current: () => false })).toBeNull();
    expect(() => host.router.key({ ...sample, location: 4 }, admitted)).toThrow("location");
    expect(samples).toEqual([sample]);

    host.dispose();
    expect(() => host.router.key(sample, admitted)).toThrow("disposed");
    expect(samples).toEqual([sample]);
  });

  test("remote revocation keeps a locally held key route active", () => {
    const keyboard = new UiKeyboard();
    const host = fixture(uiKeyboardIngress(keyboard));
    const delivered: string[] = [];
    keyboard.pushRoute("observed", () => ({
      deliver: (sample) => void delivered.push(sample.kind),
      cancel() {},
    }));
    host.router.key(keySample("KeyA"), admitted);
    host.router.key(keySample("KeyA"), admitted, "remote");
    expect(keyboard.activeSequenceCount).toBe(2);
    host.router.cancelRemoteKeys();
    expect(keyboard.activeSequenceCount).toBe(1);
    host.router.key(keySample("KeyA", "up"), admitted);
    expect(delivered).toEqual(["down", "down", "up"]);
    host.dispose();
  });

  test("key rejects stale outer admission after disposal, recovery, or a reentrant replacement", () => {
    const samples: DesktopKeySample[] = [];
    const keyboard: DesktopKeyboardIngress = {
      dispatch: (sample) => {
        samples.push(sample);
        return { nativeDefault: "allow", propagation: "continue" };
      },
      captureCancellation: () => ({ finish() {} }),
    };

    const disposed = fixture(keyboard);
    let disposalReads = 0;
    expect(
      disposed.router.key(keySample("KeyA"), {
        current: () => {
          disposalReads++;
          disposed.dispose();
          return true;
        },
      }),
    ).toBeNull();
    expect(disposalReads).toBe(1);

    const recovered = fixture(keyboard);
    let recoveryReads = 0;
    expect(
      recovered.router.key(keySample("KeyB"), {
        current: () => {
          recoveryReads++;
          recovered.router.recoverGeometry(() => {});
          return true;
        },
      }),
    ).toBeNull();
    expect(recoveryReads).toBe(1);
    recovered.dispose();

    const replaced = fixture(keyboard);
    let replacementReads = 0;
    expect(
      replaced.router.key(keySample("KeyC"), {
        current: () => {
          replacementReads++;
          expect(replaced.router.key(keySample("KeyC"), admitted)).not.toBeNull();
          return true;
        },
      }),
    ).toBeNull();
    expect(replacementReads).toBe(1);
    expect(samples.map(({ code }) => code)).toEqual(["KeyC"]);
    replaced.dispose();
  });

  test("pointer-only compositions reject keyboard ingress explicitly", () => {
    const host = fixture();
    expect(() => host.router.key(keySample("KeyA"), admitted)).toThrow(
      "Desktop keyboard ingress is unavailable",
    );
    host.dispose();
  });

  test("recovery fail-closes renderer callback routes and preserves finisher replacements", () => {
    const keyboard = new UiKeyboard();
    const host = fixture(uiKeyboardIngress(keyboard));
    host.add(1, "window", rect(0, 0, 100, 100));
    const order: string[] = [];
    const cancellations: string[] = [];
    const off = keyboard.pushRoute("desktop-test", (identity) => ({
      deliver: () => {},
      cancel: () => {
        cancellations.push(identity.code);
        order.push(`key:${identity.code}`);
        if (identity.code === "KeyA") keyboard.dispatch(keyInput(keySample("KeyC")));
        if (identity.code === "KeyB") keyboard.dispatch(keyInput(keySample("KeyE")));
      },
    }));

    host.router.key(keySample("KeyA"), admitted);
    host.roots.onSessionCancel = () => {
      order.push("roots");
      keyboard.dispatch(keyInput(keySample("KeyB")));
    };

    let acceptedDuringPublication: ReturnType<DesktopInputRouter["key"]> | undefined;
    expect(
      host.router.recoverGeometry(() => {
        acceptedDuringPublication = host.router.key(keySample("KeyD"), admitted);
        order.push("publish");
        return "published";
      }),
    ).toBe("published");
    expect(order).toEqual(["roots", "key:KeyA", "key:KeyB", "publish"]);
    expect(acceptedDuringPublication).toBeNull();
    expect(host.router.key(keySample("KeyD"), admitted)).not.toBeNull();
    expect(cancellations).toEqual(["KeyA", "KeyB"]);
    expect(keyboard.activeSequenceCount).toBe(3);
    expect(host.roots.sessionCancellations).toHaveLength(1);

    host.roots.onSessionCancel = undefined;
    for (const code of ["KeyC", "KeyD", "KeyE"]) keyboard.dispatch(keyInput(keySample(code, "up")));
    expect(keyboard.activeSequenceCount).toBe(0);
    off();
    host.dispose();
    keyboard.dispose();
  });

  test("failed recovery aggregates renderer and broker cleanup and remains blocked", () => {
    let dispatches = 0;
    let failKeyboard = true;
    let captures = 0;
    const keyboard: DesktopKeyboardIngress = {
      dispatch: () => {
        dispatches++;
        return { nativeDefault: "allow", propagation: "continue" };
      },
      captureCancellation: () => {
        const fail = captures++ === 0;
        return {
          finish: () => {
            if (fail && failKeyboard) throw new Error("keyboard cleanup failed");
          },
        };
      },
    };
    const host = fixture(keyboard);
    host.add(1, "window", rect(0, 0, 100, 100));
    host.roots.onSessionCancel = () => {
      throw new Error("renderer cleanup failed");
    };
    let published = 0;

    try {
      host.router.recoverGeometry(() => published++);
      throw new Error("expected recovery failure");
    } catch (error) {
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors.map(String)).toEqual([
        "Error: renderer cleanup failed",
        "Error: keyboard cleanup failed",
      ]);
    }
    expect(published).toBe(0);
    expect(host.router.key(keySample("KeyA"), admitted)).toBeNull();
    expect(dispatches).toBe(0);

    failKeyboard = false;
    host.roots.onSessionCancel = undefined;
    host.dispose();
  });

  test("broker capture failure still attempts renderer cancellation and aggregates failures", () => {
    let failCapture = true;
    let captures = 0;
    const keyboard: DesktopKeyboardIngress = {
      dispatch: () => ({ nativeDefault: "allow", propagation: "continue" }),
      captureCancellation: () => {
        if (failCapture && captures++ === 0) throw new Error("broker capture failed");
        return { finish() {} };
      },
    };
    const host = fixture(keyboard);
    host.add(1, "window", rect(0, 0, 100, 100));
    host.roots.onSessionCancel = () => {
      throw new Error("renderer cleanup failed");
    };
    let published = 0;

    try {
      host.router.recoverGeometry(() => published++);
      throw new Error("expected recovery failure");
    } catch (error) {
      expect(error).toBeInstanceOf(AggregateError);
      expect((error as AggregateError).errors.map(String)).toEqual([
        "Error: broker capture failed",
        "Error: renderer cleanup failed",
      ]);
    }
    expect(host.roots.sessionCancellations).toHaveLength(1);
    expect(published).toBe(0);
    expect(host.router.key(keySample("KeyA"), admitted)).toBeNull();

    failCapture = false;
    host.roots.onSessionCancel = undefined;
    host.dispose();
  });

  test("restarts reentrant measurement and routes pointer/wheel in host snapshot order", () => {
    const host = fixture();
    const lower = host.add(1, "lower", rect(0, 0, 100, 100));
    const upper = host.add(2, "upper", rect(0, 0, 100, 100));
    let once = true;
    upper.root.onMeasure = () => {
      if (!once) return;
      once = false;
      host.roots.change(upper.root, { visible: false });
    };

    expect(
      host.router.pointer({ type: "down", x: 10, y: 10, button: 0, buttons: 1 }, admitted),
    ).toBe(true);
    expect(upper.root.pointers).toHaveLength(0);
    expect(lower.root.pointers.map((sample) => sample.type)).toEqual(["down"]);

    host.router.pointer({ type: "up", x: 10, y: 10, button: 0, buttons: 0 }, admitted);
    host.roots.change(upper.root, { visible: true });
    expect(host.router.wheel({ x: 10, y: 10, deltaX: 0, deltaY: 4 }, admitted)).toBe(true);
    expect(upper.root.wheels).toHaveLength(1);
    expect(lower.root.wheels).toHaveLength(0);
    host.dispose();
  });

  test("does not fall through when activation removes the selected registration", () => {
    const host = fixture();
    const lower = host.add(1, "lower", rect(0, 0, 100, 100));
    const upper = host.add(2, "upper", rect(0, 0, 100, 100));
    upper.hooks.apply = (patch) => {
      if (patch.active) upper.registration.unregister();
    };

    expect(host.router.pointer({ type: "down", x: 5, y: 5, button: 0, buttons: 1 }, admitted)).toBe(
      false,
    );
    expect(upper.root.pointers).toHaveLength(0);
    expect(lower.root.pointers).toHaveLength(0);
    host.dispose();
  });

  test("does not retarget when activation hides the selected root", () => {
    const host = fixture();
    const lower = host.add(1, "lower", rect(0, 0, 100, 100));
    const upper = host.add(2, "upper", rect(0, 0, 100, 100));
    upper.hooks.apply = (patch) => {
      if (patch.active) host.roots.change(upper.root, { visible: false });
    };

    expect(host.router.pointer({ type: "down", x: 5, y: 5, button: 0, buttons: 1 }, admitted)).toBe(
      false,
    );
    expect(upper.root.pointers).toHaveLength(0);
    expect(lower.root.pointers).toHaveLength(0);
    host.dispose();
  });

  test("reentrant measurement preserves the newer same-id route", () => {
    const host = fixture();
    const replacement = host.add(1, "replacement", rect(100, 0, 100, 100));
    const original = host.add(2, "original", rect(0, 0, 100, 100));
    let nested = false;
    original.root.onMeasure = () => {
      if (nested) return;
      nested = true;
      host.router.pointer(
        { type: "down", x: 150, y: 10, pointerId: 14, button: 0, buttons: 1 },
        admitted,
      );
    };

    expect(
      host.router.pointer(
        { type: "down", x: 10, y: 10, pointerId: 14, button: 0, buttons: 1 },
        admitted,
      ),
    ).toBe(false);
    host.router.pointer(
      { type: "up", x: 150, y: 10, pointerId: 14, button: 0, buttons: 0 },
      admitted,
    );
    expect(original.root.pointers).toHaveLength(0);
    expect(replacement.root.pointers.map((sample) => sample.type)).toEqual(["down", "up"]);
    host.dispose();
  });

  test("reentrant activation preserves the newer same-id route", () => {
    const host = fixture();
    const replacement = host.add(1, "replacement", rect(100, 0, 100, 100));
    const original = host.add(2, "original", rect(0, 0, 100, 100));
    let nested = false;
    original.hooks.apply = (patch) => {
      if (nested || patch.active !== true) return;
      nested = true;
      host.router.pointer(
        { type: "down", x: 150, y: 10, pointerId: 17, button: 0, buttons: 1 },
        admitted,
      );
    };

    expect(
      host.router.pointer(
        { type: "down", x: 10, y: 10, pointerId: 17, button: 0, buttons: 1 },
        admitted,
      ),
    ).toBe(false);
    host.router.pointer(
      { type: "up", x: 150, y: 10, pointerId: 17, button: 0, buttons: 0 },
      admitted,
    );
    expect(original.root.pointers).toHaveLength(0);
    expect(replacement.root.pointers.map((sample) => sample.type)).toEqual(["down", "up"]);
    host.dispose();
  });

  test("holds a mouse chord on one exact route through reversed intermediate release", () => {
    const host = fixture();
    const lower = host.add(1, "lower", rect(100, 0, 100, 100));
    const upper = host.add(2, "upper", rect(0, 0, 100, 100));

    host.router.pointer({ type: "down", x: 10, y: 10, button: 0, buttons: 1 }, admitted);
    host.router.pointer({ type: "down", x: 150, y: 10, button: 2, buttons: 3 }, admitted);
    host.router.pointer({ type: "up", x: 150, y: 10, button: 0, buttons: 2 }, admitted);
    host.router.pointer({ type: "up", x: 150, y: 10, button: 2, buttons: 0 }, admitted);

    expect(upper.root.pointers.map(({ type, buttons }) => [type, buttons])).toEqual([
      ["down", 1],
      ["down", 3],
      ["up", 2],
      ["up", 0],
    ]);
    expect(lower.root.pointers).toHaveLength(0);
    host.router.pointer({ type: "move", x: 150, y: 10, buttons: 0 }, admitted);
    expect(lower.root.pointers.at(-1)?.type).toBe("move");
    host.dispose();
  });

  test("nested chord delivery commits its newer button mask", () => {
    const host = fixture();
    const lower = host.add(1, "lower", rect(100, 0, 100, 100));
    const upper = host.add(2, "upper", rect(0, 0, 100, 100));
    let nested = false;
    upper.root.onPointer = (sample) => {
      if (nested || sample.type !== "down" || sample.button !== 2) return;
      nested = true;
      host.router.pointer(
        { type: "up", x: 10, y: 10, pointerId: 15, button: 2, buttons: 1 },
        admitted,
      );
    };
    host.router.pointer(
      { type: "down", x: 10, y: 10, pointerId: 15, button: 0, buttons: 1 },
      admitted,
    );
    host.router.pointer(
      { type: "down", x: 10, y: 10, pointerId: 15, button: 2, buttons: 3 },
      admitted,
    );
    host.router.pointer({ type: "up", x: 10, y: 10, pointerId: 15, button: 0 }, admitted);
    host.router.pointer({ type: "move", x: 150, y: 10, pointerId: 15 }, admitted);

    expect(upper.root.pointers.map(({ type, buttons }) => [type, buttons])).toEqual([
      ["down", 1],
      ["down", 3],
      ["up", 1],
      ["up", 0],
    ]);
    expect(lower.root.pointers.at(-1)?.type).toBe("move");
    host.dispose();
  });

  test("event admission is not retained as chord validity and exhausted hit restarts acquire nothing", () => {
    const host = fixture();
    const lower = host.add(1, "lower", rect(100, 0, 100, 100));
    const upper = host.add(2, "upper", rect(0, 0, 100, 100));
    host.router.pointer(
      { type: "down", x: 10, y: 10, pointerId: 6, button: 0, buttons: 1 },
      admitted,
    );
    expect(
      host.router.pointer(
        { type: "move", x: 150, y: 10, pointerId: 6, buttons: 1 },
        { current: () => false },
      ),
    ).toBe(false);
    let admissionReads = 0;
    expect(
      host.router.pointer(
        { type: "move", x: 150, y: 10, pointerId: 6, buttons: 1 },
        { current: () => ++admissionReads === 1 },
      ),
    ).toBe(false);
    host.router.pointer(
      { type: "up", x: 150, y: 10, pointerId: 6, button: 0, buttons: 0 },
      admitted,
    );
    expect(upper.root.pointers.map((sample) => sample.type)).toEqual(["down", "up"]);
    expect(lower.root.pointers).toHaveLength(0);

    upper.root.onMeasure = () => {
      host.roots.change(upper.root, { visible: upper.root.visible });
    };
    expect(
      host.router.pointer(
        { type: "down", x: 10, y: 10, pointerId: 8, button: 0, buttons: 1 },
        admitted,
      ),
    ).toBe(false);
    upper.root.onMeasure = undefined;
    host.router.pointer({ type: "move", x: 150, y: 10, pointerId: 8, buttons: 0 }, admitted);
    expect(lower.root.pointers.at(-1)?.type).toBe("move");
    host.dispose();
  });

  test("a chord begun outside every root remains an exact null route until last release", () => {
    const host = fixture();
    const root = host.add(1, "window", rect(0, 0, 100, 100));
    host.router.pointer(
      { type: "down", x: 150, y: 10, pointerId: 12, button: 0, buttons: 1 },
      admitted,
    );
    host.router.pointer(
      { type: "down", x: 10, y: 10, pointerId: 12, button: 2, buttons: 3 },
      admitted,
    );
    host.router.pointer(
      { type: "up", x: 10, y: 10, pointerId: 12, button: 0, buttons: 2 },
      admitted,
    );
    host.router.pointer(
      { type: "up", x: 10, y: 10, pointerId: 12, button: 2, buttons: 0 },
      admitted,
    );
    expect(root.root.pointers).toHaveLength(0);
    host.router.pointer({ type: "move", x: 10, y: 10, pointerId: 12, buttons: 0 }, admitted);
    expect(root.root.pointers.map((sample) => sample.type)).toEqual(["move"]);
    host.dispose();
  });

  test("capture loss cancels the old root and preserves callback-created replacement routing", () => {
    const host = fixture();
    const replacement = host.add(1, "replacement", rect(100, 0, 100, 100));
    const original = host.add(2, "original", rect(0, 0, 100, 100));
    original.root.onCancel = () => {
      host.router.pointer(
        { type: "down", x: 150, y: 10, pointerId: 4, button: 0, buttons: 1 },
        admitted,
      );
    };
    host.router.pointer(
      { type: "down", x: 10, y: 10, pointerId: 4, button: 0, buttons: 1 },
      admitted,
    );

    host.router.cancelPointer(4);
    host.router.pointer(
      { type: "up", x: 150, y: 10, pointerId: 4, button: 0, buttons: 0 },
      admitted,
    );

    expect(original.root.cancellations).toEqual([4]);
    expect(replacement.root.pointers.map((sample) => sample.type)).toEqual(["down", "up"]);
    host.dispose();
  });

  test("throwing delivery removes only its route and preserves a callback replacement", () => {
    const host = fixture();
    const replacement = host.add(1, "replacement", rect(100, 0, 100, 100));
    const original = host.add(2, "original", rect(0, 0, 100, 100));
    let replace = true;
    original.root.onPointer = (sample) => {
      if (!replace || sample.type !== "down") return;
      replace = false;
      host.router.pointer(
        { type: "up", x: 10, y: 10, pointerId: 16, button: 0, buttons: 0 },
        admitted,
      );
      host.router.pointer(
        { type: "down", x: 150, y: 10, pointerId: 16, button: 0, buttons: 1 },
        admitted,
      );
      throw new Error("outer delivery failed");
    };

    expect(() =>
      host.router.pointer(
        { type: "down", x: 10, y: 10, pointerId: 16, button: 0, buttons: 1 },
        admitted,
      ),
    ).toThrow("outer delivery failed");
    host.router.pointer(
      { type: "up", x: 150, y: 10, pointerId: 16, button: 0, buttons: 0 },
      admitted,
    );

    expect(replacement.root.pointers.map((sample) => sample.type)).toEqual(["down", "up"]);
    expect(original.root.cancellations).toEqual([]);
    host.dispose();
  });

  test("a nested move does not shield a throwing route from cleanup", () => {
    const host = fixture();
    const replacement = host.add(1, "replacement", rect(100, 0, 100, 100));
    const original = host.add(2, "original", rect(0, 0, 100, 100));
    let failOuter = true;
    original.root.onPointer = (sample) => {
      if (!failOuter || sample.type !== "down") return;
      failOuter = false;
      host.router.pointer({ type: "move", x: 11, y: 11, pointerId: 18, buttons: 1 }, admitted);
      throw new Error("outer delivery failed after nested move");
    };

    expect(() =>
      host.router.pointer(
        { type: "down", x: 10, y: 10, pointerId: 18, button: 0, buttons: 1 },
        admitted,
      ),
    ).toThrow("outer delivery failed after nested move");
    host.router.pointer({ type: "move", x: 150, y: 10, pointerId: 18, buttons: 0 }, admitted);

    expect(original.root.pointers.map((sample) => sample.type)).toEqual(["down", "move"]);
    expect(replacement.root.pointers.map((sample) => sample.type)).toEqual(["move"]);
    host.dispose();
  });

  test("a rejected nested event does not shield a throwing route from cleanup", () => {
    const host = fixture();
    const replacement = host.add(1, "replacement", rect(100, 0, 100, 100));
    const original = host.add(2, "original", rect(0, 0, 100, 100));
    original.root.onPointer = (sample) => {
      if (sample.type !== "down") return;
      expect(
        host.router.pointer(
          { type: "move", x: 11, y: 11, pointerId: 19, buttons: 1 },
          { current: () => false },
        ),
      ).toBe(false);
      throw new Error("outer delivery failed after rejected event");
    };

    expect(() =>
      host.router.pointer(
        { type: "down", x: 10, y: 10, pointerId: 19, button: 0, buttons: 1 },
        admitted,
      ),
    ).toThrow("outer delivery failed after rejected event");
    host.router.pointer({ type: "move", x: 150, y: 10, pointerId: 19, buttons: 0 }, admitted);

    expect(original.root.pointers.map((sample) => sample.type)).toEqual(["down"]);
    expect(replacement.root.pointers.map((sample) => sample.type)).toEqual(["move"]);
    host.dispose();
  });

  test("root retirement refuses delivery, cancels the old tree, and preserves another root", () => {
    const host = fixture();
    const remaining = host.add(1, "remaining", rect(100, 0, 100, 100));
    const retiring = host.add(2, "retiring", rect(0, 0, 100, 100));
    retiring.root.onCancel = () => {
      host.router.pointer(
        { type: "down", x: 150, y: 10, pointerId: 9, button: 0, buttons: 1 },
        admitted,
      );
    };
    host.router.pointer(
      { type: "down", x: 10, y: 10, pointerId: 9, button: 0, buttons: 1 },
      admitted,
    );

    host.roots.retire(retiring.root);
    host.router.pointer(
      { type: "up", x: 150, y: 10, pointerId: 9, button: 0, buttons: 0 },
      admitted,
    );

    expect(retiring.root.cancellations).toEqual([9]);
    expect(remaining.root.pointers.map((sample) => sample.type)).toEqual(["down", "up"]);
    host.dispose();
  });

  test("root retirement attempts every captured pointer when one cancellation throws", () => {
    const host = fixture();
    const retiring = host.add(1, "retiring", rect(0, 0, 100, 100));
    host.router.pointer(
      { type: "down", x: 10, y: 10, pointerId: 1, button: 0, buttons: 1 },
      admitted,
    );
    host.router.pointer(
      { type: "down", x: 10, y: 10, pointerId: 2, button: 0, buttons: 1 },
      admitted,
    );
    retiring.root.onCancel = (pointerId) => {
      if (pointerId === 1) throw new Error("first cancellation failed");
    };

    expect(() => {
      host.roots.retire(retiring.root);
    }).toThrow("first cancellation failed");
    expect(retiring.root.cancellations).toEqual([1, 2]);
    host.dispose();
  });

  test("geometry recovery blocks delivery through publication and resumes only afterward", () => {
    const host = fixture();
    const root = host.add(1, "window", rect(0, 0, 100, 100));
    const order: string[] = [];
    host.roots.onSessionCancel = () => order.push("cleanup");
    host.router.pointer(
      { type: "down", x: 10, y: 10, pointerId: 3, button: 0, buttons: 1 },
      admitted,
    );

    let acceptedDuringPublication = true;
    const result = host.router.recoverGeometry(() => {
      order.push("publish");
      acceptedDuringPublication = host.router.pointer(
        { type: "down", x: 10, y: 10, pointerId: 3, button: 0, buttons: 1 },
        admitted,
      );
      return "published";
    });
    const acceptedAfterPublication = host.router.pointer(
      { type: "down", x: 10, y: 10, pointerId: 3, button: 0, buttons: 1 },
      admitted,
    );
    host.router.pointer(
      { type: "up", x: 10, y: 10, pointerId: 3, button: 0, buttons: 0 },
      admitted,
    );

    expect(result).toBe("published");
    expect(acceptedDuringPublication).toBe(false);
    expect(acceptedAfterPublication).toBe(true);
    expect(order).toEqual(["cleanup", "publish"]);
    expect(root.root.pointers.map((sample) => sample.type)).toEqual(["down", "down", "up"]);
    host.dispose();
  });

  test("failed recovery remains closed and never publishes", () => {
    const host = fixture();
    host.add(1, "window", rect(0, 0, 100, 100));
    let published = 0;
    host.roots.onSessionCancel = () => {
      throw new Error("cleanup failed");
    };

    expect(() => host.router.recoverGeometry(() => published++)).toThrow("cleanup failed");
    expect(published).toBe(0);
    expect(() =>
      host.router.pointer({ type: "move", x: 5, y: 5, buttons: 0 }, admitted),
    ).not.toThrow();
    host.roots.onSessionCancel = undefined;
    host.dispose();
  });

  test("two compositions with identical pointer ids remain isolated", () => {
    const a = fixture();
    const b = fixture();
    const rootA = a.add(1, "same", rect(0, 0, 100, 100));
    const rootB = b.add(1, "same", rect(0, 0, 100, 100));
    a.router.pointer({ type: "down", x: 5, y: 5, pointerId: 7, button: 0, buttons: 1 }, admitted);
    b.router.pointer({ type: "down", x: 5, y: 5, pointerId: 7, button: 0, buttons: 1 }, admitted);

    a.router.cancelPointer(7);
    b.router.pointer({ type: "up", x: 5, y: 5, pointerId: 7, button: 0, buttons: 0 }, admitted);

    expect(rootA.root.cancellations).toEqual([7]);
    expect(rootB.root.cancellations).toEqual([]);
    expect(rootB.root.pointers.map((sample) => sample.type)).toEqual(["down", "up"]);
    a.dispose();
    b.dispose();
  });

  test("negative signed 32-bit pointer ids (iOS Safari touch) route and cancel cleanly", () => {
    const host = fixture();
    try {
      const target = host.add(1, "touch", rect(0, 0, 100, 100));
      const safariTouchId = -123456789;
      host.router.pointer(
        { type: "down", x: 10, y: 10, pointerId: safariTouchId, button: 0, buttons: 1 },
        admitted,
      );
      host.router.pointer(
        { type: "move", x: 20, y: 20, pointerId: safariTouchId, buttons: 1 },
        admitted,
      );
      host.router.pointer(
        { type: "up", x: 20, y: 20, pointerId: safariTouchId, button: 0, buttons: 0 },
        admitted,
      );
      expect(target.root.pointers.map((sample) => sample.type)).toEqual(["down", "move", "up"]);
      expect(target.root.pointers.every((sample) => sample.pointerId === safariTouchId)).toBe(true);

      const secondTouchId = -987654321;
      host.router.pointer(
        { type: "down", x: 15, y: 15, pointerId: secondTouchId, button: 0, buttons: 1 },
        admitted,
      );
      host.router.cancelPointer(secondTouchId);
      expect(target.root.cancellations).toEqual([secondTouchId]);
    } finally {
      host.dispose();
    }
  });
});

test("opening a modal cancels a held shell pointer and blocked windows never click through", () => {
  const host = fixture();
  try {
    const background = host.add(1, "background", rect(0, 0, 100, 100));
    const parent = host.add(2, "parent", rect(0, 0, 100, 100));
    const shell = host.roots.add(3 as WidgetId, rect(110, 0, 50, 50), "surface");
    host.router.pointer({ type: "down", x: 120, y: 10, button: 0, buttons: 1 }, admitted);
    const modal = host.add(4, "dialog", rect(0, 110, 100, 50));
    const release = host.system.presentTransient(modal.window, null);
    host.router.pointer({ type: "up", x: 120, y: 10, button: 0, buttons: 0 }, admitted);
    expect(shell.pointers.map((sample) => sample.type)).toEqual(["down"]);
    expect(shell.cancellations).toEqual([1]);
    host.router.pointer({ type: "down", x: 10, y: 10, button: 0, buttons: 1 }, admitted);
    host.router.pointer({ type: "up", x: 10, y: 10, button: 0, buttons: 0 }, admitted);
    expect(parent.root.pointers).toEqual([]);
    expect(background.root.pointers).toEqual([]);
    release();
    host.router.pointer({ type: "down", x: 10, y: 10, button: 0, buttons: 1 }, admitted);
    expect(parent.root.pointers).toHaveLength(1);
  } finally {
    host.dispose();
  }
});

test("a sheet that is still mounted during dismissal takes no clicks", () => {
  const host = fixture();
  try {
    const parent = host.add(1, "parent", rect(0, 0, 100, 100));
    const sheet = host.add(2, "dialog", rect(0, 0, 100, 100));
    const release = host.system.presentTransient(sheet.window, parent.window);
    const resume = host.system.suspendTransientInput(sheet.window);
    host.router.pointer({ type: "down", x: 10, y: 10, button: 0, buttons: 1 }, admitted);
    host.router.pointer({ type: "up", x: 10, y: 10, button: 0, buttons: 0 }, admitted);
    expect(sheet.root.pointers).toEqual([]);
    expect(parent.root.pointers).toEqual([]);
    resume();
    host.router.pointer({ type: "down", x: 10, y: 10, button: 0, buttons: 1 }, admitted);
    expect(sheet.root.pointers.map((sample) => sample.type)).toEqual(["down"]);
    release();
  } finally {
    host.dispose();
  }
});

test("an exposed sheet-parent title press raises its stack while body input stays shielded", () => {
  const host = fixture();
  const parent = host.add(1, "parent", rect(0, 0, 100, 100));
  const other = host.add(2, "other", rect(110, 0, 100, 100));
  const sheet = host.add(3, "sheet", rect(20, 20, 60, 25));
  const dim = host.roots.add(4 as WidgetId, rect(0, 20, 100, 80), "surface");
  const release = host.system.presentTransient(sheet.window, parent.window);
  try {
    host.system.bringToFront(other.window);
    expect(host.system.acceptsWindowInput(parent.window)).toBe(false);
    expect(host.router.pointer({ type: "down", x: 5, y: 5, button: 0, buttons: 1 }, admitted)).toBe(
      true,
    );
    expect(parent.root.pointers.map((sample) => sample.type)).toEqual(["down"]);
    expect(parent.window.authoredGeometry().zIndex ?? 0).toBeGreaterThan(
      other.window.authoredGeometry().zIndex ?? 0,
    );
    expect(sheet.window.authoredGeometry().zIndex ?? 0).toBeGreaterThan(
      parent.window.authoredGeometry().zIndex ?? 0,
    );

    host.router.pointer({ type: "up", x: 5, y: 5, button: 0, buttons: 0 }, admitted);
    host.router.pointer({ type: "down", x: 5, y: 50, button: 0, buttons: 1 }, admitted);
    expect(dim.pointers).toHaveLength(1);
    expect(parent.root.pointers).toHaveLength(2);
    expect(host.router.wheel({ x: 5, y: 5, deltaX: 0, deltaY: 1 }, admitted)).toBe(false);
  } finally {
    release();
    host.dispose();
  }
});

test("native-control targets share activation, desktop deactivation and modal admission", () => {
  const scheduler = new ManualUiScheduler();
  const system = new DesktopWindowSystem(scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  const win = fakeWindow(501 as WidgetId, "editor").window;
  const modal = fakeWindow(502 as WidgetId, "dialog").window;
  system.register(win);
  system.register(modal);
  let target: { windowId: WidgetId | null; background: boolean } = {
    windowId: 501 as WidgetId,
    background: false,
  };
  let cancelled = 0;
  const router = new DesktopInputRouter(
    {
      target: () => target,
      cancelSession: () => {
        cancelled++;
      },
    },
    system,
    DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE,
  );
  const press: DesktopPointerSample = { type: "down", x: 10, y: 10, button: 0 };
  try {
    expect(router.pointer(press, admitted)).toBe(true);
    expect(win.frameState().active).toBe(true);
    router.blur();
    expect(cancelled).toBe(1);
    expect(win.frameState().active).toBe(true);
    target = { windowId: null, background: false };
    router.pointer(press, admitted);
    expect(win.frameState().active).toBe(true);
    target = { windowId: null, background: true };
    router.pointer(press, admitted);
    expect(win.frameState().active).toBe(false);
    const dismiss = system.presentTransient(modal, null);
    expect(router.pointer(press, admitted)).toBe(false);
    target = { windowId: 501 as WidgetId, background: false };
    expect(router.pointer(press, admitted)).toBe(false);
    expect(router.wheel({ x: 10, y: 10, deltaX: 0, deltaY: 1 }, admitted)).toBe(false);
    target = { windowId: 502 as WidgetId, background: false };
    expect(router.pointer(press, admitted)).toBe(true);
    dismiss();
  } finally {
    router.dispose();
    system.dispose();
  }
});

test("secondary shielding does not skip pointer routing or background deactivation", async () => {
  const { onContextMenuShield } = await import("../../../platform/input.ts");
  const f = fixture();
  const win = f.add(900, "editor", rect(0, 0, 100, 100));
  const off = onContextMenuShield(() => true);
  try {
    f.router.pointer({ type: "down", x: 10, y: 10, button: 2, buttons: 2 }, admitted);
    expect(win.window.frameState().active).toBe(true);
    expect(win.root.pointers[0]?.suppressContextMenu).toBe(true);
    f.router.pointer({ type: "up", x: 10, y: 10, button: 2, buttons: 0 }, admitted);
    f.router.pointer(
      { type: "down", x: 200, y: 200, button: 2, buttons: 2, background: true },
      admitted,
    );
    expect(win.window.frameState().active).toBe(false);
  } finally {
    off();
    f.dispose();
  }
});

// #2909: the desktop's own menu opens from a secondary press on the bare
// desktop on every host whose router sees that press (the native desktops
// have no OS context-menu event); the browser reports its own and says so.
describe("the bare desktop's context request", () => {
  const secondary = (x: number, y: number, background: boolean): DesktopPointerSample => ({
    type: "down",
    x,
    y,
    button: 2,
    buttons: 2,
    background,
    modifiers: { shift: false, alt: true, ctrl: false, meta: false },
  });
  const release = (x: number, y: number): DesktopPointerSample => ({
    type: "up",
    x,
    y,
    button: 2,
    buttons: 0,
  });

  test("a secondary press on the bare desktop raises it once; other presses do not", async () => {
    const { onDesktopContextRequest } = await import("../../../platform/input.ts");
    const f = fixture();
    const win = f.add(910, "editor", rect(0, 0, 100, 100));
    const requests: { x: number; y: number }[] = [];
    const off = onDesktopContextRequest((point) => requests.push({ x: point.x, y: point.y }));
    try {
      f.router.pointer(secondary(200, 150, true), admitted);
      f.router.pointer(release(200, 150), admitted);
      expect(requests).toEqual([{ x: 200, y: 150 }]);
      // A primary press on the desktop, and a secondary one on a window.
      f.router.pointer(
        { type: "down", x: 200, y: 150, button: 0, buttons: 1, background: true },
        admitted,
      );
      f.router.pointer({ type: "up", x: 200, y: 150, button: 0, buttons: 0 }, admitted);
      f.router.pointer(secondary(10, 10, false), admitted);
      f.router.pointer(release(10, 10), admitted);
      expect(requests).toEqual([{ x: 200, y: 150 }]);
      expect(win.root.pointers.some((sample) => sample.button === 2)).toBe(true);
    } finally {
      off();
      f.dispose();
    }
  });

  test("a shield or a right-click taker keeps the menu shut; a refused admission raises nothing", async () => {
    const { onContextMenuShield, onDesktopContextRequest, onDesktopRightClick } =
      await import("../../../platform/input.ts");
    const f = fixture();
    const requests: unknown[] = [];
    const taken: { alt: boolean }[] = [];
    const offRequests = onDesktopContextRequest((point) => requests.push(point));
    try {
      const offShield = onContextMenuShield(() => true);
      f.router.pointer(secondary(200, 150, true), admitted);
      f.router.pointer(release(200, 150), admitted);
      offShield();
      expect(requests).toEqual([]);

      const offTaker = onDesktopRightClick((sample) => taken.push({ alt: sample.alt }));
      f.router.pointer(secondary(200, 150, true), admitted);
      f.router.pointer(release(200, 150), admitted);
      offTaker();
      expect(taken).toEqual([{ alt: true }]);
      expect(requests).toEqual([]);

      f.router.pointer(secondary(200, 150, true), { current: () => false });
      expect(requests).toEqual([]);
    } finally {
      offRequests();
      f.dispose();
    }
  });

  test("a host that reports its own context-menu event is not asked twice", async () => {
    const { onDesktopContextRequest } = await import("../../../platform/input.ts");
    const scheduler = new ManualUiScheduler();
    const system = new DesktopWindowSystem(scheduler, {
      windowsChanged: () => {},
      windowOpened: () => {},
      windowClosing: () => {},
      windowClosed: () => {},
    });
    const router = new DesktopInputRouter(
      new FakeInputRoots(),
      system,
      DESKTOP_KEYBOARD_INGRESS_UNAVAILABLE,
      { contextMenu: "host-event" },
    );
    const requests: unknown[] = [];
    const off = onDesktopContextRequest((point) => requests.push(point));
    try {
      router.pointer(secondary(200, 150, true), admitted);
      router.pointer(release(200, 150), admitted);
      expect(requests).toEqual([]);
    } finally {
      off();
      router.dispose();
      system.dispose();
      scheduler.dispose();
    }
  });
});
