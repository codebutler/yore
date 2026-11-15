import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Checkbox } from "../../gui/internal/widgets/checkbox.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Slider } from "../../gui/internal/widgets/slider.ts";
import type { WidgetEvent } from "./types.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
);

type PointerEvent = Extract<WidgetEvent, { readonly type: "pointer" }>;

function fixture(
  root: Box,
  width = 160,
  height = 120,
  hooks: { readonly geometryRead?: () => void; readonly invalidate?: () => void } = {},
) {
  root.w(width).h(height);
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "skia-host-input-cancellation.test.ts:28: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, { ui: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: width,
        viewportHeight: height,
        get containingWidth() {
          hooks.geometryRead?.();
          return width;
        },
        get containingHeight() {
          hooks.geometryRead?.();
          return height;
        },
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
    invalidate: hooks.invalidate,
  });
  const tree = renderer.tree(root.id);
  let disposed = false;
  return {
    renderer,
    tree,
    dispose() {
      if (disposed) return;
      disposed = true;
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

function multiFixture(roots: readonly Box[], width = 160, height = 120) {
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "skia-host-input-cancellation.test.ts:73: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, { ui: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const target = {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      typography: { family: "ui" as const, size: 14 },
      metrics: {
        viewportWidth: width,
        viewportHeight: height,
        containingWidth: width,
        containingHeight: height,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const mounts = new Set<{ dispose(): void }>();
  const mount = (root: Box) => {
    root.w(width).h(height);
    const mounted = root.mount(renderer, target);
    mounts.add(mounted);
    let live = true;
    return {
      tree: renderer.tree(root.id),
      dispose() {
        if (!live) return;
        live = false;
        mounts.delete(mounted);
        mounted.dispose();
      },
    };
  };
  const mounted = roots.map(mount);
  let disposed = false;
  return {
    renderer,
    mounted,
    mount,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const current of Array.from(mounts)) current.dispose();
      mounts.clear();
      text.dispose();
      surface.dispose();
    },
  };
}

const spaceDown = {
  kind: "down",
  key: " ",
  code: "Space",
  repeat: false,
  composing: false,
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
} as const;

test("pointer loss keeps the first chord owner and leaves focus and unrelated streams alone", () => {
  const first = new Box().flow("column").w(40).h(20).tabIndex(0);
  const second = new Box().flow("column").w(40).h(20);
  const other = new Box().flow("column").w(40).h(20);
  const events: Array<{ owner: string; event: PointerEvent }> = [];
  first.onPointerEvent((event) => events.push({ owner: "first", event }));
  second.onPointerEvent((event) => events.push({ owner: "second", event }));
  other.onPointerEvent((event) => events.push({ owner: "other", event }));
  let rejectGeometry = false;
  const host = fixture(new Box().flow("column").children([first, second, other]), 160, 120, {
    geometryRead: () => {
      if (rejectGeometry) throw new Error("cancellation read live geometry");
    },
  });
  try {
    first.focus();
    host.renderer.pointer(host.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 7,
      button: 0,
      buttons: 1,
    });
    const lifetime = host.tree.pointerLifetimes.get(7);
    host.renderer.pointer(host.tree, {
      type: "down",
      x: 5,
      y: 25,
      pointerId: 7,
      button: 2,
      buttons: 3,
    });
    host.renderer.pointer(host.tree, {
      type: "up",
      x: 5,
      y: 25,
      pointerId: 7,
      button: 2,
      buttons: 1,
    });
    host.renderer.pointer(host.tree, {
      type: "down",
      x: 5,
      y: 45,
      pointerId: 8,
      button: 0,
      buttons: 1,
    });

    expect(host.tree.pointerLifetimes.get(7)).toBe(lifetime);
    rejectGeometry = true;
    host.renderer.cancelHostInput(host.tree, { type: "pointer", pointerId: 7 });

    expect(
      events
        .filter(({ event }) => event.phase !== "enter" && event.phase !== "leave")
        .map(({ owner, event }) => [owner, event.phase, event.clientX, event.clientY]),
    ).toEqual([
      ["first", "down", 5, 5],
      ["second", "down", 5, 25],
      ["second", "up", 5, 25],
      ["other", "down", 5, 45],
      ["first", "cancel", 5, 25],
    ]);
    expect(
      requireFixture(
        events.at(-1),
        "skia-host-input-cancellation.test.ts:202: expected events.at(-1)",
      ).event.bounds,
    ).toMatchObject({ top: 0, height: 20 });
    expect(host.tree.focus).toBe(first.id);
    expect(host.tree.pointerLifetimes.has(7)).toBe(false);
    expect(host.tree.pointerLifetimes.has(8)).toBe(true);

    host.renderer.cancelHostInput(host.tree, { type: "pointer", pointerId: 7 });
    expect(events.filter(({ event }) => event.phase === "cancel")).toHaveLength(1);
  } finally {
    host.dispose();
  }
});

test("intermediate chord releases preserve capture and lifetime in either release order", () => {
  for (const releasePrimaryFirst of [false, true]) {
    const target = new Box().flow("column").w(40).h(20);
    const phases: string[] = [];
    target.onPointerEvent((event) => {
      if (event.phase !== "enter" && event.phase !== "leave") phases.push(event.phase);
      if (event.phase === "down" && event.button === 0) target.capturePointer(event.pointerId);
    });
    const host = fixture(new Box().flow("column").child(target));
    try {
      host.renderer.pointer(host.tree, {
        type: "down",
        x: 5,
        y: 5,
        pointerId: 11,
        button: 0,
        buttons: 1,
      });
      const lifetime = host.tree.pointerLifetimes.get(11);
      const capture = host.tree.captures.get(11);
      host.renderer.pointer(host.tree, {
        type: "down",
        x: 80,
        y: 80,
        pointerId: 11,
        button: 2,
        buttons: 3,
      });
      host.renderer.pointer(host.tree, {
        type: "up",
        x: 80,
        y: 80,
        pointerId: 11,
        button: releasePrimaryFirst ? 0 : 2,
        buttons: releasePrimaryFirst ? 2 : 1,
      });
      expect(host.tree.pointerLifetimes.get(11)).toBe(lifetime);
      expect(host.tree.captures.get(11)).toBe(capture);

      if (releasePrimaryFirst) {
        host.renderer.pointer(host.tree, {
          type: "up",
          x: 80,
          y: 80,
          pointerId: 11,
          button: 2,
          buttons: 0,
        });
        expect(phases).toEqual(["down", "down", "up", "up"]);
      } else {
        host.renderer.cancelHostInput(host.tree, { type: "pointer", pointerId: 11 });
        expect(phases).toEqual(["down", "down", "up", "cancel"]);
      }
      expect(host.tree.pointerLifetimes.has(11)).toBe(false);
      expect(host.tree.captures.has(11)).toBe(false);
    } finally {
      host.dispose();
    }
  }
});

test("host cancellation retires shared Button, check, and Slider pointer coordinators", () => {
  const button = new Button("Go").w(80).h(20);
  const check = new Checkbox("Check").w(80).h(20);
  const slider = new Slider(50).w(120).h(20);
  const phases = new Map<number, string[]>();
  for (const control of [button, check, slider])
    control.onPointerEvent((event) => {
      const current = phases.get(event.pointerId) ?? [];
      if (event.phase !== "enter" && event.phase !== "leave") current.push(event.phase);
      phases.set(event.pointerId, current);
    });
  const host = fixture(new Box().flow("column").children([button, check, slider]));
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 5, pointerId: 21 });
    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 25, pointerId: 22 });
    host.renderer.pointer(host.tree, { type: "down", x: 60, y: 49, pointerId: 23 });
    expect(host.tree.buttonPointerOperations.has(21)).toBe(true);
    expect(host.tree.checkPointerOperations.has(22)).toBe(true);
    expect(host.tree.sliderPointerOperations.has(23)).toBe(true);

    host.renderer.cancelHostInput(host.tree, { type: "session" });

    expect(phases.get(21)).toEqual(["down", "cancel"]);
    expect(phases.get(22)).toEqual(["down", "cancel"]);
    expect(phases.get(23)).toEqual(["down", "cancel"]);
    expect(check.state.control.checked).toBe(false);
    expect(host.tree.sliderActive.has(slider.id)).toBe(false);
    expect(host.tree.buttonPointerOperations.size).toBe(0);
    expect(host.tree.checkPointerOperations.size).toBe(0);
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    expect(host.tree.pointerLifetimes.size).toBe(0);
  } finally {
    host.dispose();
  }
});

test("recursive cancellation cannot redeliver and preserves a same-id replacement stream", () => {
  const first = new Button("First").w(80).h(20);
  const second = new Button("Second").w(80).h(20);
  const host = fixture(new Box().flow("column").children([first, second]));
  let cancels = 0;
  let presses = 0;
  first.onPointerEvent((event) => {
    if (event.phase !== "cancel") return;
    cancels++;
    host.renderer.cancelHostInput(host.tree, { type: "pointer", pointerId: event.pointerId });
    host.renderer.pointer(host.tree, {
      type: "down",
      x: 5,
      y: 25,
      pointerId: event.pointerId,
      button: 0,
      buttons: 1,
    });
  });
  widgetKernel(second).onPressEvent(() => presses++);
  try {
    host.renderer.pointer(host.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 31,
      button: 0,
      buttons: 1,
    });
    host.renderer.cancelHostInput(host.tree, { type: "pointer", pointerId: 31 });
    expect(cancels).toBe(1);
    expect(host.tree.buttonPointerOperations.get(31)?.id).toBe(second.id);
    expect(host.tree.pointerLifetimes.has(31)).toBe(true);

    host.renderer.pointer(host.tree, {
      type: "up",
      x: 5,
      y: 25,
      pointerId: 31,
      button: 0,
      buttons: 0,
    });
    expect(presses).toBe(1);
  } finally {
    host.dispose();
  }
});

test("invalidation can replace the retiring pointer without stale sample writes", () => {
  const first = new Box().flow("column").w(40).h(20);
  const second = new Box().flow("column").w(40).h(20);
  const phases: string[] = [];
  first.onPointerEvent(
    (event) =>
      event.phase !== "enter" && event.phase !== "leave" && phases.push(`first:${event.phase}`),
  );
  second.onPointerEvent(
    (event) =>
      event.phase !== "enter" && event.phase !== "leave" && phases.push(`second:${event.phase}`),
  );
  let replaceOnInvalidate = false;
  let replaced = false;
  let host!: ReturnType<typeof fixture>;
  host = fixture(new Box().flow("column").children([first, second]), 160, 120, {
    invalidate: () => {
      if (!replaceOnInvalidate || replaced) return;
      replaced = true;
      host.renderer.pointer(host.tree, {
        type: "down",
        x: 5,
        y: 25,
        pointerId: 33,
        button: 0,
        buttons: 1,
      });
    },
  });
  try {
    host.renderer.pointer(host.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 33,
      button: 0,
      buttons: 1,
    });
    const oldLifetime = host.tree.pointerLifetimes.get(33);
    replaceOnInvalidate = true;

    host.renderer.cancelHostInput(host.tree, { type: "pointer", pointerId: 33 });

    expect(phases).toEqual(["first:down", "second:down", "first:cancel"]);
    expect(host.tree.pointerLifetimes.get(33)).not.toBe(oldLifetime);
    expect(host.tree.pointerSamples.get(33)).toMatchObject({ type: "down", x: 5, y: 25 });
    expect(host.tree.pointerPresentation).toMatchObject({ pointerId: 33, x: 5, y: 25 });
  } finally {
    replaceOnInvalidate = false;
    host.dispose();
  }
});

test("invalidation disposal cannot repopulate a stopped pointer ledger", () => {
  const target = new Box().flow("column").w(40).h(20);
  const phases: string[] = [];
  target.onPointerEvent(
    (event) => event.phase !== "enter" && event.phase !== "leave" && phases.push(event.phase),
  );
  let disposeOnInvalidate = false;
  let host!: ReturnType<typeof fixture>;
  host = fixture(new Box().flow("column").child(target), 160, 120, {
    invalidate: () => {
      if (disposeOnInvalidate) host.dispose();
    },
  });
  host.renderer.pointer(host.tree, {
    type: "down",
    x: 5,
    y: 5,
    pointerId: 34,
    button: 0,
    buttons: 1,
  });
  disposeOnInvalidate = true;

  expect(() => {
    host.renderer.cancelHostInput(host.tree, { type: "pointer", pointerId: 34 });
  }).not.toThrow();
  expect(phases).toEqual(["down"]);
  expect(host.tree.stopped).toBe(true);
  expect(host.tree.pointerSamples.size).toBe(0);
  expect(host.tree.pointerLifetimes.size).toBe(0);
  expect(host.tree.activePointers.size).toBe(0);
});

test("a pointer-cancel callback can acquire a same-widget key operation without stale session blur", () => {
  const button = new Button("Go").w(80).h(20);
  const host = fixture(new Box().flow("column").child(button));
  button.onPointerEvent((event) => {
    if (event.phase === "cancel") host.renderer.keySample(host.tree, spaceDown);
  });
  try {
    button.focus();
    host.renderer.pointer(host.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 35,
      button: 0,
      buttons: 1,
    });
    const prior = host.tree.inputs.heldKeyOperations(button.id);

    host.renderer.cancelHostInput(host.tree, { type: "session" });

    expect(host.tree.focus).toBe(button.id);
    expect(host.tree.keyPressed).toBe(button.id);
    const current = host.tree.inputs.heldKeyOperations(button.id);
    expect(prior).toEqual([]);
    expect(current).toHaveLength(1);
    expect(current[0].coordinator).toBe("button");
  } finally {
    host.dispose();
  }
});

test("ordinary session loss clears a focused Button's pointer and Space operations", () => {
  const button = new Button("Go").w(80).h(20);
  const host = fixture(new Box().flow("column").child(button));
  let presses = 0;
  widgetKernel(button).onPressEvent(() => presses++);
  try {
    button.focus();
    host.renderer.pointer(host.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 36,
      button: 0,
      buttons: 1,
    });
    host.renderer.keySample(host.tree, spaceDown);
    expect(host.tree.inputs.heldKeyOperations(button.id)).toHaveLength(1);

    host.renderer.cancelHostInput(host.tree, { type: "session" });

    expect(host.tree.inputs.heldKeyOperations(button.id)).toEqual([]);
    expect(host.tree.focus).toBeNull();
    expect(host.tree.keyPressed).toBeNull();
    expect(host.tree.pointerLifetimes.size).toBe(0);
    expect(host.tree.buttonPointerOperations.size).toBe(0);
    expect(host.renderer.keySample(host.tree, { ...spaceDown, kind: "up" })).toBe(false);
    expect(presses).toBe(0);

    button.focus();
    host.renderer.keySample(host.tree, spaceDown);
    host.renderer.keySample(host.tree, { ...spaceDown, kind: "up" });
    expect(presses).toBe(1);
  } finally {
    host.dispose();
  }
});

test("held-key receipts expose only live check and Slider coordinator state", () => {
  const check = new Checkbox("Check").w(80).h(20);
  const slider = new Slider(50).w(120).h(20);
  const root = new Box().flow("column").children([check, slider]);
  const host = fixture(root);
  const absent = new Button("Absent");
  try {
    expect(host.tree.inputs.heldKeyOperations(absent.id)).toEqual([]);
    check.focus();
    host.renderer.keySample(host.tree, spaceDown);
    const checkReceipts = host.tree.inputs.heldKeyOperations(check.id);
    expect(checkReceipts).toHaveLength(1);
    expect(checkReceipts[0]).toMatchObject({ coordinator: "check" });
    expect(Object.isFrozen(checkReceipts)).toBe(true);
    expect(Object.isFrozen(checkReceipts[0])).toBe(true);

    root.remove(check);
    root.flush();
    expect(host.tree.inputs.heldKeyOperations(check.id)).toEqual([]);

    slider.focus();
    expect(
      host.renderer.keySample(host.tree, {
        ...spaceDown,
        key: "ArrowRight",
        code: "ArrowRight",
      }),
    ).toBe(true);
    // Slider's routing correlation remains until keyup, but its shared
    // semantic operation commits on keydown and is no longer held.
    expect(host.tree.inputs.heldKeyOperations(slider.id)).toEqual([]);
    host.renderer.keySample(host.tree, {
      ...spaceDown,
      kind: "up",
      key: "ArrowRight",
      code: "ArrowRight",
    });

    host.dispose();
    expect(host.tree.inputs.heldKeyOperations(slider.id)).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("a handled key callback without a shared arm is not an acquisition", () => {
  const target = new Box().flow("column").w(80).h(20).tabIndex(0);
  const host = fixture(new Box().flow("column").child(target));
  let handled = false;
  target.onKeyEvent(() => ({ type: "consume" }));
  target.onPointerEvent((event) => {
    if (event.phase !== "cancel") return;
    handled = host.renderer.keySample(host.tree, spaceDown);
  });
  try {
    target.focus();
    host.renderer.pointer(host.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 37,
      button: 0,
      buttons: 1,
    });

    host.renderer.cancelHostInput(host.tree, { type: "session" });

    expect(handled).toBe(true);
    expect(host.tree.inputs.heldKeyOperations(target.id)).toEqual([]);
    expect(host.tree.focus).toBeNull();
    expect(host.tree.keyPressed).toBeNull();
  } finally {
    host.dispose();
  }
});

test("a key acquired and released inside pointer cancellation does not retain focus", () => {
  const button = new Button("Go").w(80).h(20);
  const host = fixture(new Box().flow("column").child(button));
  let presses = 0;
  widgetKernel(button).onPressEvent(() => presses++);
  button.onPointerEvent((event) => {
    if (event.phase !== "cancel") return;
    host.renderer.keySample(host.tree, spaceDown);
    host.renderer.keySample(host.tree, { ...spaceDown, kind: "up" });
  });
  try {
    button.focus();
    host.renderer.pointer(host.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 38,
      button: 0,
      buttons: 1,
    });

    host.renderer.cancelHostInput(host.tree, { type: "session" });

    expect(presses).toBe(1);
    expect(host.tree.inputs.heldKeyOperations(button.id)).toEqual([]);
    expect(host.tree.focus).toBeNull();
    expect(host.tree.keyPressed).toBeNull();
  } finally {
    host.dispose();
  }
});

test("session blur preserves same-widget focus and key reacquired by the blur callback", () => {
  const button = new Button("Go").w(80).h(20);
  const host = fixture(new Box().flow("column").child(button));
  const focus: boolean[] = [];
  let reacquire = false;
  button.onFocusEvent((event) => {
    focus.push(event.focused);
    if (!event.focused && reacquire) {
      button.focus();
      host.renderer.keySample(host.tree, spaceDown);
    }
  });
  try {
    button.focus();
    host.renderer.keySample(host.tree, spaceDown);
    const originalFocusRevision = host.tree.focusRevision;
    const originalKey = host.tree.inputs.heldKeyOperations(button.id)[0];
    reacquire = true;

    host.renderer.cancelHostInput(host.tree, { type: "session" });

    expect(focus).toEqual([true, false, true]);
    expect(host.tree.focus).toBe(button.id);
    expect(host.tree.focusRevision).toBeGreaterThan(originalFocusRevision);
    expect(host.tree.keyPressed).toBe(button.id);
    const currentKey = host.tree.inputs.heldKeyOperations(button.id)[0];
    expect(currentKey.coordinator).toBe("button");
    expect(currentKey.operation).not.toBe(originalKey.operation);
  } finally {
    host.dispose();
  }
});

test("layout-time held-key acquisition is revalidated while a completed key permits blur", () => {
  for (const releaseBeforeLayoutReturns of [false, true]) {
    const button = new Button("Go").w(80).h(20);
    let observeGeometry = () => {};
    const host = fixture(new Box().flow("column").child(button), 160, 120, {
      geometryRead: () => {
        observeGeometry();
      },
    });
    try {
      button.focus();
      let acquire = true;
      observeGeometry = () => {
        if (!acquire) return;
        acquire = false;
        host.renderer.keySample(host.tree, spaceDown);
        if (releaseBeforeLayoutReturns)
          host.renderer.keySample(host.tree, { ...spaceDown, kind: "up" });
      };

      host.renderer.cancelHostInput(host.tree, { type: "session" });

      if (releaseBeforeLayoutReturns) {
        expect(host.tree.inputs.heldKeyOperations(button.id)).toEqual([]);
        expect(host.tree.focus).toBeNull();
        expect(host.tree.keyPressed).toBeNull();
      } else {
        expect(host.tree.inputs.heldKeyOperations(button.id)).toHaveLength(1);
        expect(host.tree.focus).toBe(button.id);
        expect(host.tree.keyPressed).toBe(button.id);
      }
    } finally {
      host.dispose();
    }
  }
});

test("focus cancellation revalidates its acquisition after layout observation redirects focus", () => {
  const first = new Button("First").w(80).h(20);
  const second = new Button("Second").w(80).h(20);
  let observeGeometry = () => {};
  const host = fixture(new Box().flow("column").children([first, second]), 160, 120, {
    geometryRead: () => {
      observeGeometry();
    },
  });
  try {
    first.focus();
    let redirect = true;
    observeGeometry = () => {
      if (!redirect) return;
      redirect = false;
      second.focus();
    };

    host.renderer.cancelHostInput(host.tree, { type: "session" });

    expect(host.tree.focus).toBe(second.id);
    expect(host.tree.keyPressed).toBeNull();
  } finally {
    host.dispose();
  }
});

test("session cancellation continues after callback failures and is safe after disposal", () => {
  const first = new Box().flow("column").w(40).h(20);
  const second = new Box().flow("column").w(40).h(20).tabIndex(0);
  const phases: string[] = [];
  let replace = true;
  first.onPointerEvent((event) => {
    if (event.phase === "cancel") {
      if (replace) {
        replace = false;
        host.renderer.pointer(host.tree, {
          type: "down",
          x: 5,
          y: 25,
          pointerId: 43,
          button: 0,
          buttons: 1,
        });
      }
      throw new Error("scripted cancellation failure");
    }
  });
  second.onPointerEvent(
    (event) => event.phase !== "enter" && event.phase !== "leave" && phases.push(event.phase),
  );
  const host = fixture(new Box().flow("column").children([first, second]));
  try {
    second.focus();
    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 5, pointerId: 41 });
    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 25, pointerId: 42 });

    expect(() => {
      host.renderer.cancelHostInput(host.tree, { type: "session" });
    }).toThrow("scripted cancellation failure");
    expect(phases).toEqual(["down", "down", "cancel"]);
    expect(host.tree.pointerLifetimes.size).toBe(1);
    expect(host.tree.pointerLifetimes.has(43)).toBe(true);
    expect(host.tree.pointerPresentation?.pointerId).toBe(43);
    expect(host.tree.focus).toBeNull();

    host.dispose();
    expect(() => {
      host.renderer.cancelHostInput(host.tree, { type: "session" });
    }).not.toThrow();
  } finally {
    if (!host.tree.stopped) host.dispose();
  }
});

test("batch session cancellation preserves pointer, focus, and key reacquired in a later root", () => {
  const trigger = new Button("Trigger").w(80).h(20);
  const target = new Button("Target").w(80).h(20);
  const firstRoot = new Box().flow("column").child(trigger);
  const secondRoot = new Box().flow("column").child(target);
  const host = multiFixture([firstRoot, secondRoot]);
  const [first, second] = host.mounted;
  let originalPointer: unknown;
  let originalKey: unknown;
  trigger.onPointerEvent((event) => {
    if (event.phase !== "cancel") return;
    host.renderer.pointer(second.tree, {
      type: "up",
      x: 5,
      y: 5,
      pointerId: 72,
      button: 0,
      buttons: 0,
    });
    host.renderer.pointer(second.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 72,
      button: 0,
      buttons: 1,
    });
    host.renderer.keySample(second.tree, { ...spaceDown, kind: "up" });
    target.focus();
    host.renderer.keySample(second.tree, spaceDown);
  });
  try {
    target.focus();
    host.renderer.pointer(first.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 71,
      button: 0,
      buttons: 1,
    });
    host.renderer.pointer(second.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 72,
      button: 0,
      buttons: 1,
    });
    host.renderer.keySample(second.tree, spaceDown);
    originalPointer = second.tree.pointerLifetimes.get(72);
    originalKey = second.tree.inputs.heldKeyOperations(target.id)[0]?.operation;

    host.renderer.cancelHostInputSession([first.tree, second.tree]);

    expect(first.tree.pointerLifetimes.size).toBe(0);
    expect(second.tree.pointerLifetimes.get(72)).not.toBe(originalPointer);
    expect(second.tree.pointerSamples.get(72)).toMatchObject({ type: "down", x: 5, y: 5 });
    expect(second.tree.focus).toBe(target.id);
    expect(second.tree.keyPressed).toBe(target.id);
    const currentKey = second.tree.inputs.heldKeyOperations(target.id);
    expect(currentKey).toHaveLength(1);
    expect(currentKey[0].operation).not.toBe(originalKey);
  } finally {
    host.dispose();
  }
});

test("batch session cancellation preserves a later primary arm and capture in an existing chord", () => {
  const trigger = new Button("Trigger").w(80).h(20);
  const target = new Button("Target").w(80).h(20);
  const host = multiFixture([
    new Box().flow("column").child(trigger),
    new Box().flow("column").child(target),
  ]);
  const [first, second] = host.mounted;
  target.onPointerEvent((event) => {
    if (event.phase === "down" && event.button === 0) target.capturePointer(event.pointerId);
  });
  trigger.onPointerEvent((event) => {
    if (event.phase !== "cancel") return;
    host.renderer.pointer(second.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 77,
      button: 0,
      buttons: 3,
    });
  });
  try {
    host.renderer.pointer(first.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 76,
      button: 0,
      buttons: 1,
    });
    host.renderer.pointer(second.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 77,
      button: 2,
      buttons: 2,
    });
    const chordLifetime = second.tree.pointerLifetimes.get(77);
    const chordSample = second.tree.pointerSamples.get(77);
    expect(second.tree.buttonPointerOperations.has(77)).toBe(false);
    expect(second.tree.captures.has(77)).toBe(false);

    host.renderer.cancelHostInputSession([first.tree, second.tree]);

    expect(second.tree.pointerLifetimes.get(77)).toBe(chordLifetime);
    expect(second.tree.pointerLifetimes.get(77)?.retiring).toBe(false);
    expect(second.tree.buttonPointerOperations.get(77)?.id).toBe(target.id);
    expect(second.tree.captures.get(77)?.id).toBe(target.id);
    expect(second.tree.pointerSamples.get(77)).not.toBe(chordSample);
    expect(second.tree.pointerSamples.get(77)).toMatchObject({
      type: "down",
      button: 0,
      buttons: 3,
    });

    host.renderer.cancelHostInput(second.tree, { type: "pointer", pointerId: 77 });
    expect(second.tree.pointerLifetimes.has(77)).toBe(false);
    expect(second.tree.buttonPointerOperations.has(77)).toBe(false);
    expect(second.tree.captures.has(77)).toBe(false);
  } finally {
    host.dispose();
  }
});

test("batch session cancellation ignores a later root removed and replaced by an earlier callback", () => {
  const trigger = new Button("Trigger").w(80).h(20);
  const secondRoot = new Box().flow("column").child(new Button("Second").w(80).h(20));
  const replacementRoot = new Box().flow("column").child(new Button("Replacement").w(80).h(20));
  const host = multiFixture([new Box().flow("column").child(trigger), secondRoot]);
  const [first, oldSecond] = host.mounted;
  let replacement: ReturnType<typeof host.mount> | null = null;
  const currentReplacement = (): ReturnType<typeof host.mount> | null => replacement;
  trigger.onPointerEvent((event) => {
    if (event.phase !== "cancel") return;
    oldSecond.dispose();
    replacement = host.mount(replacementRoot);
    host.renderer.pointer(replacement.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 82,
      button: 0,
      buttons: 1,
    });
  });
  try {
    host.renderer.pointer(first.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 81,
      button: 0,
      buttons: 1,
    });
    host.renderer.pointer(oldSecond.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 82,
      button: 0,
      buttons: 1,
    });

    host.renderer.cancelHostInputSession([first.tree, oldSecond.tree]);

    expect(oldSecond.tree.stopped).toBe(true);
    expect(replacement).not.toBeNull();
    expect(
      requireFixture(
        currentReplacement(),
        "skia-host-input-cancellation.test.ts:937: expected replacement",
      ).tree,
    ).not.toBe(oldSecond.tree);
    expect(
      requireFixture(
        currentReplacement(),
        "skia-host-input-cancellation.test.ts:938: expected replacement",
      ).tree.pointerLifetimes.has(82),
    ).toBe(true);
    expect(() => {
      host.renderer.cancelHostInputSession([oldSecond.tree, oldSecond.tree]);
    }).not.toThrow();
    expect(
      requireFixture(
        currentReplacement(),
        "skia-host-input-cancellation.test.ts:942: expected replacement",
      ).tree.pointerLifetimes.has(82),
    ).toBe(true);
  } finally {
    host.dispose();
  }
});

test("batch session cancellation deduplicates roots and continues through callback failures", () => {
  const controls = ["first", "second", "third"].map((label) => new Button(label).w(80).h(20));
  const hosts = controls.map((control) => new Box().flow("column").child(control));
  const host = multiFixture(hosts);
  const cancels = [0, 0, 0];
  controls.forEach((control, index) =>
    control.onPointerEvent((event) => {
      if (event.phase !== "cancel") return;
      cancels[index]++;
      if (index < 2)
        throw new Error(`${index === 0 ? "first" : "second"} root cancellation failed`);
    }),
  );
  try {
    host.mounted.forEach(({ tree }, index) =>
      host.renderer.pointer(tree, {
        type: "down",
        x: 5,
        y: 5,
        pointerId: 90 + index,
        button: 0,
        buttons: 1,
      }),
    );
    const [first, second, third] = host.mounted.map(({ tree }) => tree);

    let failure: unknown;
    try {
      host.renderer.cancelHostInputSession([first, first, second, third, second]);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors.map(String)).toEqual([
      "Error: first root cancellation failed",
      "Error: second root cancellation failed",
    ]);
    expect(cancels).toEqual([1, 1, 1]);
    expect(host.mounted.map(({ tree }) => tree.pointerLifetimes.size)).toEqual([0, 0, 0]);

    expect(() => {
      host.renderer.cancelHostInputSession([third, second, first, third]);
    }).not.toThrow();
    expect(cancels).toEqual([1, 1, 1]);
  } finally {
    host.dispose();
  }
});

test("hover-only batch cancellation preserves a later root's same-widget observation identity", () => {
  const first = new Box().flow("column").w(40).h(20);
  const second = new Box().flow("column").w(40).h(20);
  const host = multiFixture([
    new Box().flow("column").child(first),
    new Box().flow("column").child(second),
  ]);
  const [a, b] = host.mounted;
  const changes: boolean[] = [];
  second.onHoverChange((hovered) => changes.push(hovered));
  first.onHoverChange((hovered) => {
    if (!hovered) host.renderer.pointer(b.tree, { type: "move", x: 6, y: 6, pointerId: 82 });
  });
  try {
    first.flush();
    second.flush();
    host.renderer.pointer(a.tree, { type: "move", x: 5, y: 5, pointerId: 81 });
    host.renderer.pointer(b.tree, { type: "move", x: 5, y: 5, pointerId: 82 });
    const old = b.tree.pointerPresentation;
    host.renderer.cancelHostInputSession([a.tree, b.tree]);
    expect(changes).toEqual([true]);
    expect(b.tree.pointerPresentation).not.toBe(old);
    expect(b.tree.hover).toBe(second.id);
    expect(b.tree.presentationPath).toEqual([second.id, b.tree.scene.rootId]);
  } finally {
    host.dispose();
  }
});

test("hover cancellation uses retained geometry and continues leaves after callback errors", () => {
  const child = new Box().flow("column").w(40).h(20);
  const root = new Box().flow("column").child(child);
  const changes: string[] = [];
  let rejectGeometry = false;
  const host = fixture(root, 160, 120, {
    geometryRead: () => {
      if (rejectGeometry) throw new Error("cancellation read host geometry");
    },
  });
  child.onHoverChange((hovered) => {
    if (!hovered) {
      changes.push("child");
      throw new Error("leave failed");
    }
  });
  root.onHoverChange((hovered) => {
    if (!hovered) changes.push("root");
  });
  try {
    root.flush();
    host.renderer.pointer(host.tree, { type: "move", x: 5, y: 5 });
    rejectGeometry = true;
    expect(() => {
      host.renderer.cancelHostInput(host.tree, { type: "session" });
    }).toThrow("leave failed");
    expect(changes).toEqual(["child", "root"]);
    expect(host.tree.pointerPresentation).toBeNull();
    expect(host.tree.hover).toBeNull();
  } finally {
    rejectGeometry = false;
    host.dispose();
  }
});
