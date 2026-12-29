import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Slider } from "../../gui/internal/widgets/slider.ts";
import { Checkbox } from "../../gui/internal/widgets/checkbox.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { windowSystem } from "../../gui/internal/window-system.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaPointerSample } from "./skia-renderer.ts";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { remoteDesktopPointerId } from "../desktop-remote-input.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
const uiFont = new Uint8Array(
  readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
);
function fixture(sheet = false, scale = 1) {
  const surface = requireFixture(
    kit.MakeSurface(Math.round(80 * scale), Math.round(80 * scale)),
    "Expected scaled window surface",
  );
  const text = new SkiaText(kit, { ui: uiFont });
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: { sheet, name: "context", noTitlebar: true, noResize: true, width: 80, height: 80 },
  });
  const child = new Box().w(40).h(40);
  root.child(child);
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    scale,
    palette: themePalette("light"),
    reducedMotion: true,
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
  });
  root.reveal(false);
  root.setActive(true);
  const tree = renderer.tree(root.frameId());
  const pointer = (extra: Partial<SkiaPointerSample> = {}) =>
    renderer.pointer(tree, {
      type: "down",
      pointerId: 1,
      x: 10,
      y: 10,
      button: 0,
      buttons: 1,
      pointerType: "mouse",
      primary: true,
      ...extra,
    });
  return {
    root,
    child,
    tree,
    renderer,
    pointer,
    mounted,
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("frame drag preserves clicks below threshold and suppresses them after movement", () => {
  const f = fixture();
  let clicks = 0;
  const events: string[] = [];
  try {
    widgetKernel(f.child).onPressEvent(() => {
      clicks++;
    });
    f.root.onFrameEvent((event) => events.push(event.type));
    f.root.flush();
    f.pointer();
    f.pointer({ type: "move", x: 12 });
    f.pointer({ type: "up", x: 12, buttons: 0 });
    expect(clicks).toBe(1);
    expect(f.root.frame().left).toBe(0);
    events.length = 0;
    f.pointer();
    f.pointer({ type: "move", x: 30, y: 40 });
    f.pointer({ type: "up", x: 30, y: 40, buttons: 0 });
    expect(f.root.frame()).toMatchObject({ left: 20, top: 30 });
    expect(clicks).toBe(1);
    expect(events).toEqual(["drag-start", "drag-move", "drag-end", "geometry-settled"]);
  } finally {
    f.dispose();
  }
});

test("frame drag samples live clamp/grid policy and snaps on release", () => {
  const f = fixture();
  try {
    f.root
      .setSnapToGrid(() => true)
      .setDragClamp((left, top) => ({ left: Math.min(25, left), top }));
    f.pointer();
    f.pointer({ type: "move", x: 44, y: 23 });
    expect(f.root.frame().left).toBe(25);
    // The elastic offset (11.8) lands on the device-pixel grid (scale 1).
    expect(f.root.frame().top).toBe(12);
    f.pointer({ type: "up", x: 44, y: 23, buttons: 0 });
    expect(f.root.frame()).toMatchObject({ left: 30, top: 10 });
  } finally {
    f.dispose();
  }
});

// A remote viewer's drag (`bindDesktopRemoteInput` → the router → this
// renderer, on a remote pointer id) ends as a local one does: its up is a
// release and snaps, its cancel does not (#b5: the DOM remote path never
// snapped).
test("a remote pointer's drag snaps on its up and not on a cancel", () => {
  for (const [end, expected] of [
    ["up", { left: 30, top: 10 }],
    ["cancel", { left: 25, top: 12 }],
  ] as const) {
    const f = fixture();
    try {
      f.root
        .setSnapToGrid(() => true)
        .setDragClamp((left, top) => ({ left: Math.min(25, left), top }));
      const pointerId = remoteDesktopPointerId(1);
      f.pointer({ pointerId });
      f.pointer({ pointerId, type: "move", x: 44, y: 23 });
      f.pointer({ pointerId, type: end, x: 44, y: 23, buttons: 0 });
      expect({ end, frame: f.root.frame() }).toMatchObject({ end, frame: expected });
    } finally {
      f.dispose();
    }
  }
});

test("a drag without snap steps on device pixels and settles on whole CSS px", () => {
  const f = fixture(false, 1.5);
  const settled: { left: number; top: number }[] = [];
  try {
    f.root.onFrameEvent((event) => {
      if (event.type === "geometry-settled") settled.push(event.frame);
    });
    f.pointer();
    f.pointer({ type: "move", x: 30.4, y: 40.5 });
    // On the device grid at scale 1.5: thirds of a CSS px.
    expect(f.root.frame().left * 1.5).toBeCloseTo(31, 9);
    expect(f.root.frame().top * 1.5).toBeCloseTo(46, 9);
    f.pointer({ type: "up", x: 30.4, y: 40.5, buttons: 0 });
    expect(f.root.frame()).toMatchObject({ left: 21, top: 31 });
    expect(settled.map(({ left, top }) => ({ left, top }))).toEqual([{ left: 21, top: 31 }]);
  } finally {
    f.dispose();
  }
});

for (const cancellation of ["cancel", "lost", "host", "hide"] as const)
  test(`frame drag retires once on ${cancellation} and never resumes on hover`, () => {
    const f = fixture();
    let ends = 0;
    try {
      f.root.onFrameEvent((event) => {
        if (event.type === "drag-end") ends++;
      });
      f.pointer();
      f.pointer({ type: "move", x: 30, y: 40 });
      if (cancellation === "host") f.renderer.cancelHostInput(f.tree, { type: "session" });
      else if (cancellation === "hide") f.root.visible(false);
      else
        f.pointer({
          type: cancellation === "lost" ? "move" : "cancel",
          streamCapture: cancellation === "lost" ? "lost" : undefined,
          buttons: 0,
        });
      expect(ends).toBe(1);
      if (cancellation === "hide") f.root.visible(true);
      f.pointer({ type: "move", x: 60, y: 60, buttons: 0 });
      expect(f.root.frame()).toMatchObject({ left: 20, top: 30 });
      expect(ends).toBe(1);
    } finally {
      f.dispose();
    }
  });

test("retiring a window inside drag-start prevents stale movement", () => {
  const f = fixture();
  try {
    f.root.onFrameEvent((event) => {
      if (event.type === "drag-start") f.root.visible(false);
    });
    f.pointer();
    f.pointer({ type: "move", x: 30, y: 40 });
    expect(f.root.frame()).toMatchObject({ left: 0, top: 0 });
    expect(f.tree.pointerLifetimes.size).toBe(0);
  } finally {
    f.dispose();
  }
});

test("sheets never acquire a frame drag", () => {
  const f = fixture(true);
  try {
    f.pointer();
    f.pointer({ type: "move", x: 40, y: 40 });
    f.pointer({ type: "up", x: 40, y: 40, buttons: 0 });
    expect(f.root.frame()).toMatchObject({ left: 0, top: 0 });
  } finally {
    f.dispose();
  }
});

test("throwing drag callbacks end the acquired gesture and preserve failure identity", () => {
  const f = fixture();
  const failure = new Error("drag callback failed");
  let ends = 0;
  try {
    f.root.onFrameEvent((event) => {
      if (event.type === "drag-move") throw failure;
      if (event.type === "drag-end") ends++;
    });
    f.pointer();
    expect(() => f.pointer({ type: "move", x: 40, y: 40 })).toThrow(failure);
    expect(ends).toBe(1);
    expect(f.tree.pointerLifetimes.size).toBe(0);
  } finally {
    f.dispose();
  }
});

test("presses outside a titleless frame do not acquire window movement", () => {
  const f = fixture();
  try {
    f.pointer({ x: 100, y: 100 });
    f.pointer({ type: "move", x: 150, y: 150 });
    f.pointer({ type: "up", x: 150, y: 150, buttons: 0 });
    expect(f.root.frame()).toMatchObject({ left: 0, top: 0 });
  } finally {
    f.dispose();
  }
});

test("a semantic no-drag affordance owns its pointer stream inside a titleless frame", () => {
  const f = fixture();
  try {
    f.child.noDrag();
    f.root.flush();
    f.pointer();
    f.pointer({ type: "move", x: 40, y: 40 });
    f.pointer({ type: "up", x: 40, y: 40, buttons: 0 });
    expect(f.root.frame()).toMatchObject({ left: 0, top: 0 });
  } finally {
    f.dispose();
  }
});

test("a widget that handles drags owns the press: its drag runs and the titleless frame stays", () => {
  const f = fixture();
  const phases: string[] = [];
  try {
    f.child.onDrag((event) => {
      phases.push(event.phase);
      return { type: "prevent-default" };
    });
    expect(f.child.state.interactions.dragBlock).toBe(true);
    f.root.flush();
    f.pointer();
    f.pointer({ type: "move", x: 40, y: 40 });
    f.pointer({ type: "up", x: 40, y: 40, buttons: 0 });
    expect(f.root.frame()).toMatchObject({ left: 0, top: 0 });
    expect(phases).toEqual(["start", "move", "end"]);
  } finally {
    f.dispose();
  }
});

test("pointer-owning controls never start a frame drag: the kernel marks them, not a renderer list", () => {
  for (const make of [() => new Button("OK"), () => new Checkbox(), () => new Slider()]) {
    const f = fixture();
    try {
      const control = make().w(40).h(40);
      expect(control.state.interactions.dragBlock).toBe(true);
      f.child.child(control);
      f.root.flush();
      f.pointer();
      f.pointer({ type: "move", x: 40, y: 40 });
      f.pointer({ type: "up", x: 40, y: 40, buttons: 0 });
      expect(f.root.frame()).toMatchObject({ left: 0, top: 0 });
    } finally {
      f.dispose();
    }
  }
});

test("a press reports the kind of pointer that made it", () => {
  const f = fixture();
  const kinds: (string | undefined)[] = [];
  try {
    f.child.child(new Box().w(30).h(30));
    widgetKernel(f.child).onPressEvent((event) => kinds.push(event.pointerType));
    f.root.flush();
    for (const pointerType of ["mouse", "touch", "pen"] as const) {
      f.pointer({ pointerType });
      f.pointer({ pointerType, type: "up", buttons: 0 });
    }
    expect(kinds).toEqual(["mouse", "touch", "pen"]);
  } finally {
    f.dispose();
  }
});

test("pointer press counts preserve double clicks and reset after cancellation or movement", () => {
  const f = fixture();
  const counts: number[] = [];
  try {
    f.child.child(new Box().w(30).h(30));
    widgetKernel(f.child).onPressEvent((event) => counts.push(event.clickCount));
    f.root.flush();
    const click = () => {
      f.pointer();
      f.pointer({ type: "up", buttons: 0 });
    };
    click();
    click();
    expect(counts).toEqual([1, 2]);
    f.pointer();
    f.pointer({ type: "cancel", buttons: 0 });
    click();
    expect(counts).toEqual([1, 2, 1]);
    // Moving away and returning between clicks breaks the sequence too.
    f.pointer({ type: "move", x: 30, buttons: 0 });
    f.pointer({ type: "move", x: 10, buttons: 0 });
    click();
    expect(counts).toEqual([1, 2, 1, 1]);
    // A different pointer must not inherit the first pointer's count.
    f.pointer({ pointerId: 2 });
    f.pointer({ pointerId: 2, type: "up", buttons: 0 });
    expect(counts).toEqual([1, 2, 1, 1, 1]);
  } finally {
    f.dispose();
  }
});

test("two taps are a double-tap though each finger is a pointer of its own", () => {
  const f = fixture();
  const counts: number[] = [];
  try {
    f.child.child(new Box().w(30).h(30));
    widgetKernel(f.child).onPressEvent((event) => counts.push(event.clickCount));
    f.root.flush();
    const tap = (pointerId: number, pointerType: "touch" | "mouse" = "touch") => {
      f.pointer({ pointerId, pointerType });
      f.pointer({ pointerId, pointerType, type: "up", buttons: 0 });
    };
    tap(10);
    tap(11);
    expect(counts).toEqual([1, 2]);
    // A mouse click after a tap starts a sequence of its own.
    tap(1, "mouse");
    expect(counts).toEqual([1, 2, 1]);
  } finally {
    f.dispose();
  }
});

test("a press inside the content moves the window once that is asked for", () => {
  const f = fixture(true);
  const seen: string[] = [];
  try {
    windowSystem(f.root).onFrameEvent((event) => {
      if (event.type.startsWith("drag")) seen.push(event.type);
    });
    const before = f.root.frame();
    f.pointer();
    f.pointer({ type: "move", x: 20 });
    expect(seen).toEqual([]);
    windowSystem(f.root).beginDrag(1, 10, 10);
    f.pointer({ type: "move", x: 30, y: 15 });
    expect(f.root.frame()).toMatchObject({ left: before.left + 20, top: before.top + 5 });
    f.pointer({ type: "up", x: 30, y: 15, buttons: 0 });
    expect(seen).toEqual(["drag-start", "drag-move", "drag-end"]);
    // A pointer that is not down moves nothing.
    windowSystem(f.root).beginDrag(1, 10, 10);
    f.pointer({ type: "move", x: 50, buttons: 0 });
    expect(seen).toHaveLength(3);
  } finally {
    f.dispose();
  }
});

test("a field has the focus again when the host's keyboard comes back", () => {
  const f = fixture();
  try {
    const [first, second] = [new Button("one"), new Button("two")];
    f.child.child(first).child(second);
    f.root.flush();
    first.focus();
    expect(f.tree.focus).toBe(first.id);
    f.renderer.observeHostBlur(f.tree);
    expect(f.tree.focus).toBeNull();
    f.renderer.observeHostFocus(f.tree);
    expect(f.tree.focus).toBe(first.id);
    // What took it meanwhile keeps it, and one that is gone gets nothing.
    f.renderer.observeHostBlur(f.tree);
    second.focus();
    f.renderer.observeHostFocus(f.tree);
    expect(f.tree.focus).toBe(second.id);
    f.renderer.observeHostBlur(f.tree);
    second.dispose();
    f.root.flush();
    f.renderer.observeHostFocus(f.tree);
    expect(f.tree.focus).toBeNull();
  } finally {
    f.dispose();
  }
});
