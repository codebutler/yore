import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import type { ButtonControlInput, FocusObservation, WidgetHostInputSink } from "./types.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const ignored = { type: "ignored" } as const;
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
);

function fixture(observeFocus: (observation: FocusObservation) => void = () => {}) {
  const button = new Button("Go").w(20).h(20);
  const second = new Button("Second").w(20).h(20);
  const third = new Button("Third").w(20).h(20);
  const root = new Box().flow("column").w(80).h(80).children([button, second, third]);
  const surface = requireFixture(
    kit.MakeSurface(80, 80),
    "skia-button-input.test.ts:22: expected kit.MakeSurface(80, 80)",
  );
  const text = new SkiaText(kit, { ui: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const calls: ButtonControlInput[] = [];
  let nextOperation = 40;
  const inputs: WidgetHostInputSink = {
    event: () => ignored,
    cancelPointerGestures: () => {},
    observeFocus,
    key: () => ({ handled: false, response: ignored, nativeDefault: "allow" }),
    wheel: () => false,
    observePointerPress: () => {},
    pointerDown: () => ({ type: "ignored" }),
    heldKeyOperations: () => [],
    button: (input) => {
      calls.push(input);
      return {
        handled: true,
        response: ignored,
        nativeDefault: "suppress",
        effect: { type: "none" },
      };
    },
    beginButtonOperation: () => nextOperation++,
  };
  const tree = renderer.mount(
    root.snapshot(),
    {
      kit,
      surface,
      text,
      palette: themePalette("light"),
      scale: 1,
      environment: {
        typography: { family: "ui", size: 14 },
        metrics: {
          viewportWidth: 80,
          viewportHeight: 80,
          containingWidth: 80,
          containingHeight: 80,
          fontSize: 14,
          characterWidth: 7,
          safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
        },
      },
    },
    () => ignored,
    inputs,
  );
  return {
    button,
    second,
    third,
    calls,
    renderer,
    tree,
    dispose: () => {
      if (!tree.stopped) renderer.unmount(tree);
      text.dispose();
      surface.dispose();
    },
  };
}

test("an inert ancestor is not a pointer target", () => {
  const host = fixture();
  try {
    const parent = host.button.parent;
    expect(parent).not.toBeNull();
    host.renderer.apply(host.tree, [
      {
        type: "semantics",
        id: requireFixture(parent, "skia-button-input.test.ts:92: expected parent").id,
        changes: { inert: true },
      },
    ]);
    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 5, pointerId: 3 });
    expect(host.calls).toEqual([]);
  } finally {
    host.dispose();
  }
});

test("Button release outside routes one correlated down and up without adapter activation", () => {
  const host = fixture();
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 5, pointerId: 7 });
    host.renderer.pointer(host.tree, { type: "up", x: 50, y: 50, pointerId: 7 });
    expect(host.calls.map((input) => input.type === "button-pointer" && input.phase)).toEqual([
      "down",
      "up",
    ]);
    expect(host.calls.map((input) => input.operation)).toEqual([40, 40]);
    expect(host.calls[1]).toMatchObject({ type: "button-pointer", inside: false });
  } finally {
    host.dispose();
  }
});

test("Button pointer leave preserves its active operation through re-entry and release", () => {
  const host = fixture();
  try {
    expect(host.renderer.requestFocus(host.tree, { id: host.button.id, focusVisible: true })).toBe(
      "confirmed",
    );
    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 5, pointerId: 17 });
    const operation = host.tree.buttonPointerOperations.get(17);
    expect(operation?.id).toBe(host.button.id);
    expect(host.renderer.pointerLeave(host.tree, 18)).toBe(false);
    expect(host.renderer.pointerLeave(host.tree, 17)).toBe(true);
    expect(host.tree.buttonPointerOperations.get(17)).toBe(operation);
    expect(host.tree.focus).toBe(host.button.id);
    host.renderer.pointer(host.tree, { type: "move", x: 5, y: 5, pointerId: 17 });
    expect(host.tree.hover).toBe(host.button.id);
    host.renderer.pointer(host.tree, { type: "up", x: 5, y: 5, pointerId: 17 });
    expect(host.calls.map((input) => input.type === "button-pointer" && input.phase)).toEqual([
      "down",
      "up",
    ]);
    expect(host.tree.buttonPointerOperations.has(17)).toBe(false);
  } finally {
    host.dispose();
  }
});

test("an authored child cursor does not steal its parent Button hover", () => {
  const host = fixture();
  const leaf = new Box().flow("column").w(20).h(20).cursor("crosshair");
  try {
    host.renderer.apply(host.tree, [
      { type: "children", id: host.button.id, children: [leaf.snapshot()] },
    ]);
    host.tree.flush();
    const rect = host.tree.layout.get(leaf.id).rect;
    host.renderer.pointer(host.tree, {
      type: "move",
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      pointerId: 71,
    });
    expect(host.tree.hover).toBe(host.button.id);
    expect(host.renderer.pointerCursor(host.tree)).toBe("crosshair");
    host.renderer.apply(host.tree, [{ type: "paint", id: leaf.id, changes: { cursor: "copy" } }]);
    expect(host.tree.hover).toBe(host.button.id);
    expect(host.renderer.pointerCursor(host.tree)).toBe("copy");
  } finally {
    host.dispose();
  }
});

test("focus observation reentrancy does not publish a stale requested focus", () => {
  const observations: FocusObservation[] = [];
  let reenter = false;
  let host!: ReturnType<typeof fixture>;
  host = fixture((observation) => {
    observations.push(observation);
    if (reenter && observation.id === host.button.id && !observation.focused) {
      reenter = false;
      expect(
        host.renderer.requestFocus(host.tree, {
          id: host.third.id,
          focusVisible: true,
        }),
      ).toBe("confirmed");
    }
  });
  try {
    expect(host.renderer.requestFocus(host.tree, { id: host.button.id, focusVisible: true })).toBe(
      "confirmed",
    );
    observations.length = 0;
    reenter = true;
    expect(host.renderer.requestFocus(host.tree, { id: host.second.id, focusVisible: true })).toBe(
      "rejected",
    );
    expect(host.tree.focus).toBe(host.third.id);
    expect(observations).toEqual([
      { id: host.button.id, focused: false },
      { id: host.second.id, focused: false },
      { id: host.third.id, focused: true },
    ]);
  } finally {
    host.dispose();
  }
});

test("focus request reports rejection when old-focus observation unmounts the tree", () => {
  let unmountOnBlur = false;
  let host!: ReturnType<typeof fixture>;
  host = fixture((observation) => {
    if (unmountOnBlur && observation.id === host.button.id && !observation.focused)
      host.renderer.unmount(host.tree);
  });
  try {
    expect(host.renderer.requestFocus(host.tree, { id: host.button.id, focusVisible: true })).toBe(
      "confirmed",
    );
    unmountOnBlur = true;
    expect(host.renderer.requestFocus(host.tree, { id: host.second.id, focusVisible: true })).toBe(
      "rejected",
    );
  } finally {
    host.dispose();
  }
});

test("Button cancellation routes exactly once and retires pointer correlation", () => {
  const host = fixture();
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 5, pointerId: 8 });
    host.renderer.pointer(host.tree, { type: "cancel", x: 5, y: 5, pointerId: 8 });
    host.renderer.pointer(host.tree, { type: "cancel", x: 5, y: 5, pointerId: 8 });
    expect(host.calls.map((input) => input.type === "button-pointer" && input.phase)).toEqual([
      "down",
      "cancel",
    ]);
  } finally {
    host.dispose();
  }
});

test("Button ineligibility cancels from operation correlation even after pressed paint clears", () => {
  const host = fixture();
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 5, y: 5, pointerId: 9 });
    host.renderer.apply(host.tree, [
      { type: "control", id: host.button.id, changes: { enabled: false } },
    ]);
    expect(host.calls.map((input) => input.type === "button-pointer" && input.phase)).toEqual([
      "down",
      "cancel",
    ]);
    expect(host.tree.buttonPointerOperations.size).toBe(0);
  } finally {
    host.dispose();
  }
});

test("a second quick Button press in place reports a click count of two", () => {
  const host = fixture();
  try {
    const press = (x: number) => {
      host.renderer.pointer(host.tree, { type: "down", x, y: 5, pointerId: 3 });
      host.renderer.pointer(host.tree, { type: "up", x, y: 5, pointerId: 3 });
    };
    press(5);
    press(5);
    // Too far from the last press: a new first click.
    press(12);
    expect(
      host.calls.map((input) => input.type === "button-pointer" && input.sample.detail),
    ).toEqual([1, 1, 2, 2, 1, 1]);
  } finally {
    host.dispose();
  }
});
