import { describe, expect, test } from "bun:test";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type {
  DesktopInputAdmission,
  DesktopInputFrameReceipt,
  DesktopInputRootReceipt,
  DesktopInputRootSnapshot,
  DesktopInputRoots,
  DesktopPointerSample,
  DesktopWheelSample,
} from "../../sdk/platform/desktop-input-routing.ts";
import type { Rect, WidgetId } from "../../sdk/platform/renderer/types.ts";
import { ManualUiScheduler } from "../../sdk/platform/ui-scheduler.ts";
import { DesktopInputRouter } from "./desktop-input-router.ts";
import { DesktopWindowSystem } from "./desktop-window-system.ts";

const admitted: DesktopInputAdmission = { current: () => true };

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

  add(rootId: WidgetId, rect: Rect): FakeRoot {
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
          current: () =>
            root.state === "live" &&
            this.#revision === revision &&
            root.rect === rect &&
            root.visible === visible,
        };
        return frame;
      },
      pointer: (sample) => {
        if (root.state !== "live") return false;
        root.pointers.push(sample);
        root.onPointer?.(sample);
        return true;
      },
      pointerLeave: (pointerId) => {
        if (root.state !== "live") return false;
        root.leaves.push(pointerId);
        return true;
      },
      wheel: (sample) => {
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

  cancelSession(receipts: readonly DesktopInputRootReceipt[]): void {
    this.sessionCancellations.push([...receipts]);
    this.onSessionCancel?.();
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
  };
  const hooks: {
    apply?: (patch: Partial<FrameState>) => void;
    geometry?: () => void;
  } = {};
  const window = {
    frameId: () => frameId,
    app: () => app,
    group: () => null,
    isGroupLead: () => false,
    isAlwaysOnTop: () => false,
    usesIndependentStack: () => false,
    frame: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    authoredGeometry: () => ({ left: null, top: null, width: null, height: null, zIndex }),
    frameState: () => state,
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
  } as unknown as Window;
  return { window, hooks };
}

function rect(left: number, top: number, width: number, height: number): Rect {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

function fixture() {
  const scheduler = new ManualUiScheduler();
  const roots = new FakeInputRoots();
  const system = new DesktopWindowSystem(scheduler, {
    windowsChanged: () => {},
    windowOpened: () => {},
    windowClosing: () => {},
    windowClosed: () => {},
  });
  const router = new DesktopInputRouter(roots, system);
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

    upper.root.onMeasure = () => host.roots.change(upper.root, { visible: upper.root.visible });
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

    expect(() => host.roots.retire(retiring.root)).toThrow("first cancellation failed");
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
});
