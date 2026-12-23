import { required as requireFixture } from "../../std/testing/required.ts";
import { Color } from "../../std/color.ts";
import { Style } from "../../gui/internal/style.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Overlay } from "../../gui/internal/widgets/overlay.ts";
import { percent } from "../../gui/internal/widgets/widget.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import type { WidgetEvent } from "./types.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { RemoteRoot } from "../../gui/internal/remote-root.ts";
import { createShadowNode, ShadowTree } from "../../gui/internal/shadow-tree.ts";
import type { MainMessage, WorkerMessage } from "../../gui/internal/app-worker-protocol.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
type Pointer = Extract<WidgetEvent, { type: "pointer" }>;
function fixture(relativeWidth = false, at: Box | Overlay = new Box()) {
  const root = at
      .flexCol()
      .w(relativeWidth ? percent(100) : 100)
      .h(100),
    child = new Box().flow("column").w(20).h(20);
  root.child(child);
  const surface = requireFixture(
    kit.MakeSurface(100, 100),
    "skia-pointer.test.ts:27: expected kit.MakeSurface(100, 100)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 100,
        viewportHeight: 100,
        containingWidth: 100,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  return {
    root,
    child,
    renderer,
    mounted,
    tree: renderer.tree(root.id),
    pixels: () => {
      renderer.draw(renderer.tree(root.id));
      const image = surface.makeImageSnapshot();
      try {
        return Array.from(
          requireFixture(
            image.readPixels(0, 0, {
              width: 100,
              height: 100,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-pointer.test.ts:60: expected image.readPixels(0, 0, { width: 100, height: 100, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SR",
          ),
        );
      } finally {
        image.delete();
      }
    },
    dispose: () => {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("inactive windows retain logical focus without painting its frame", () => {
  const app = fixture();
  try {
    app.child.tabIndex(0).focusStyle(new Style().focusRing()).flush();
    app.renderer.requestFocus(app.tree, { token: 1, id: app.child.id, focusVisible: true });
    app.tree.flush();
    expect(app.tree.layout.get(app.child.id).paint.outline).toMatchObject({ pattern: "dashed" });
    app.tree.active = false;
    app.tree.flush();
    expect(app.tree.focus).toBe(app.child.id);
    expect(app.tree.layout.get(app.child.id).paint.outline).toBeUndefined();
    app.tree.active = true;
    app.tree.flush();
    expect(app.tree.layout.get(app.child.id).paint.outline).toMatchObject({ pattern: "dashed" });
  } finally {
    app.dispose();
  }
});

test("a press on what an overlay holds is not one on its backdrop", () => {
  const overlay = new Overlay();
  let dismissed = 0;
  overlay.onDismiss(() => dismissed++);
  const app = fixture(false, overlay);
  const click = (x: number, y: number) => {
    app.renderer.pointer(app.tree, { type: "down", x, y });
    app.renderer.pointer(app.tree, { type: "up", x, y });
  };
  try {
    click(5, 5);
    expect(dismissed).toBe(0);
    click(60, 60);
    expect(dismissed).toBe(1);
  } finally {
    app.dispose();
  }
});

test("outside presses identify non-interactive content and semantic ancestors", () => {
  const app = fixture();
  const outside: Extract<WidgetEvent, { type: "outside-press" }>[] = [];
  try {
    const sibling = new Box().flow("column").w(20).h(20).controlId("yore-context-menu-forged");
    app.root.child(sibling);
    app.child.onOutsidePressEvent((event) => {
      outside.push(event);
    });
    app.root.flush();
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5 });
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5 });
    expect(outside).toHaveLength(0);
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 25 });
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 25 });
    expect(outside).toHaveLength(1);
    expect(outside[0].targetWidgets).toEqual([sibling.id, app.root.id]);
    expect(outside[0]).toMatchObject({ id: app.child.id, clientX: 5, clientY: 25 });
    app.renderer.pointer(app.tree, { type: "down", x: 150, y: 150 });
    expect(outside[1].targetWidgets).toEqual([]);
  } finally {
    app.dispose();
  }
});

test("a pass-through root admits only a child that opts back into pointer input", () => {
  const app = fixture();
  try {
    app.root.pointerEvents("none");
    app.child.pointerEvents("auto");
    app.root.flush();
    expect(app.renderer.pointerHit(app.tree, 5, 5)).toBe(true);
    expect(app.renderer.pointerHit(app.tree, 50, 50)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("a cached point hit follows later visibility and pointer-event changes", () => {
  const app = fixture();
  try {
    app.root.pointerEvents("none");
    app.child.pointerEvents("auto");
    app.root.flush();
    expect(app.renderer.pointerHit(app.tree, 5, 5)).toBe(true);
    expect(app.renderer.pointerHit(app.tree, 5, 5)).toBe(true);
    app.child.hidden(true).flush();
    expect(app.renderer.pointerHit(app.tree, 5, 5)).toBe(false);
    app.child.hidden(false).flush();
    expect(app.renderer.pointerHit(app.tree, 5, 5)).toBe(true);
    app.child.pointerEvents("none").flush();
    expect(app.renderer.pointerHit(app.tree, 5, 5)).toBe(false);
    app.child.pointerEvents("auto").flush();
    expect(app.renderer.pointerHit(app.tree, 5, 5)).toBe(true);
  } finally {
    app.dispose();
  }
});

test("a repeated sync hit reuses its walk and a layout-only resize invalidates it", () => {
  const app = fixture(true);
  const layout = app.tree.layout;
  const originalGet = layout.get.bind(layout);
  let reads = 0;
  layout.get = (id) => {
    reads++;
    return originalGet(id);
  };
  try {
    const sceneRevision = app.tree.scene.revision;
    expect(app.renderer.pointerHit(app.tree, 75, 5)).toBe(true);
    expect(reads).toBeGreaterThan(0);
    reads = 0;
    expect(app.renderer.pointerHit(app.tree, 75, 5)).toBe(true);
    expect(reads).toBe(0);

    Object.assign(app.tree.target.environment.metrics, {
      containingWidth: 50,
      viewportWidth: 50,
    });
    expect(app.tree.scene.revision).toBe(sceneRevision);
    expect(app.renderer.pointerHit(app.tree, 75, 5)).toBe(false);
    expect(app.renderer.pointerHit(app.tree, 25, 5)).toBe(true);
    expect(app.tree.scene.revision).toBe(sceneRevision);
  } finally {
    layout.get = originalGet;
    app.dispose();
  }
});

test("physical relative movement survives a fixed pointer-lock position", () => {
  const app = fixture();
  const movements: Array<[number, number]> = [];
  try {
    app.child.onPointer((event) => {
      if (event.phase === "move") movements.push([event.movementX, event.movementY]);
    });
    app.root.flush();
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, pointerId: 1 });
    app.renderer.pointer(app.tree, {
      type: "move",
      x: 5,
      y: 5,
      pointerId: 1,
      movementX: 7,
      movementY: -3,
    });
    expect(movements.at(-1)).toEqual([7, -3]);
  } finally {
    app.dispose();
  }
});

test("generic presses retain disabled physical geometry and revalidate after pointer callbacks", () => {
  const app = fixture();
  let presses = 0;
  try {
    app.root.onPressEvent(() => presses++);
    app.child.control({ enabled: false });
    app.root.flush();

    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5 });
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5 });
    expect(presses).toBe(0);

    app.child.control({ enabled: true });
    app.root.flush();
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5 });
    app.child.control({ enabled: false }).flush();
    app.child.control({ enabled: true }).flush();
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5 });
    expect(presses).toBe(0);

    let disableOnUp = true;
    app.child.control({ enabled: true });
    app.root.onPointer((event) => {
      if (disableOnUp && event.phase === "up") app.child.control({ enabled: false });
    });
    app.root.flush();
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5 });
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5 });
    expect(presses).toBe(0);

    disableOnUp = false;
    app.child.control({ enabled: true });
    const disabledSibling = new Box().flow("column").w(20).h(20).control({ enabled: false });
    app.root.child(disabledSibling).flush();
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5 });
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 25 });
    expect(presses).toBe(0);
  } finally {
    app.dispose();
  }
});

test("pointer leave clears only hover and ignores a retired tree", () => {
  const app = fixture();
  try {
    app.child.onPointer(() => {});
    app.root.flush();
    app.renderer.pointer(app.tree, { type: "move", x: 5, y: 5, pointerId: 7 });
    expect(app.tree.hover).toBe(app.child.id);
    expect(app.tree.hoverPointerId).toBe(7);
    expect(app.renderer.pointerLeave(app.tree, 8)).toBe(false);
    expect(app.tree.hover).toBe(app.child.id);
    expect(app.renderer.pointerLeave(app.tree, 7)).toBe(true);
    expect(app.tree.hover).toBeNull();
    expect(app.tree.hoverPointerId).toBeNull();
    expect(app.renderer.pointerLeave(app.tree, 7)).toBe(false);
    app.mounted.dispose();
    expect(app.renderer.pointerLeave(app.tree, 7)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("passive hover and parent-hover follow physical presentation ancestry without handlers", () => {
  const app = fixture();
  let moves = 0;
  const passive = app.child
    .hover(new Style().background(Color.accent.withOpacity(0.31)))
    .parentHover(new Style().opacity(0.44));
  const sibling = new Box().flow("column").w(20).h(20);
  try {
    app.root.hover(new Style().background(Color.accent.withOpacity(0.29)));
    app.root.child(sibling).flush();

    app.renderer.pointer(app.tree, { type: "move", x: 5, y: 5, pointerId: 51 });
    expect(app.tree.hover).toBeNull();
    expect(app.tree.presentationPath).toEqual([passive.id, app.root.id]);
    expect(app.tree.layout.get(passive.id).paint.background).toEqual({
      token: "accent",
      opacity: 0.31,
    });
    expect(app.tree.layout.get(app.root.id).paint.background).toEqual({
      token: "accent",
      opacity: 0.29,
    });

    passive.control({ enabled: false }).flush();
    app.renderer.draw(app.tree);
    expect(app.tree.presentationPath).toEqual([passive.id, app.root.id]);
    expect(app.tree.layout.get(passive.id).paint.background).toBeUndefined();
    passive.control({ enabled: true }).flush();

    passive
      .onPointer((event) => {
        if (event.phase === "move") moves++;
      })
      .flush();
    app.renderer.pointer(app.tree, { type: "move", x: 6, y: 6, pointerId: 51 });
    expect(moves).toBe(1);
    expect(app.tree.hover).toBe(passive.id);
    expect(app.tree.presentationPath).toEqual([passive.id, app.root.id]);
    expect(app.tree.layout.get(passive.id).paint.background).toEqual({
      token: "accent",
      opacity: 0.31,
    });

    app.renderer.pointer(app.tree, { type: "move", x: 5, y: 25, pointerId: 51 });
    expect(app.tree.presentationPath).toEqual([sibling.id, app.root.id]);
    expect(app.tree.layout.get(passive.id).paint.opacity).toBe(0.44);

    expect(app.renderer.pointerLeave(app.tree, 52)).toBe(false);
    expect(app.renderer.pointerLeave(app.tree, 51)).toBe(true);
    expect(app.tree.presentationPath).toEqual([]);
    expect(app.tree.layout.get(passive.id).paint.opacity).toBeUndefined();
  } finally {
    app.dispose();
  }
});

test("stationary pointer presentation follows reparenting and hidden topology", () => {
  const app = fixture();
  const oldParent = app.root;
  const newParent = new Box().flow("column").w(100).h(40);
  try {
    app.child.hover(new Style().background(Color.accent.withOpacity(0.32)));
    oldParent.child(newParent).flush();
    app.renderer.pointer(app.tree, { type: "move", x: 5, y: 5, pointerId: 61 });
    expect(app.tree.presentationPath).toEqual([app.child.id, oldParent.id]);

    newParent.child(app.child).flush();
    app.renderer.draw(app.tree);
    expect(app.tree.presentationPath).toEqual([app.child.id, newParent.id, oldParent.id]);
    expect(app.tree.layout.get(app.child.id).paint.background).toEqual({
      token: "accent",
      opacity: 0.32,
    });

    newParent.hidden().flush();
    app.renderer.draw(app.tree);
    expect(app.tree.presentationPath).toEqual([oldParent.id]);

    app.mounted.dispose();
    expect(app.tree.presentationPath).toEqual([]);
    expect(app.renderer.pointerLeave(app.tree, 61)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("focus-within follows accepted focus through same-tree reparent and retirement", () => {
  const app = fixture();
  const first = new Box()
    .flow("column")
    .w(40)
    .h(40)
    .focusWithin(new Style().background(Color.accent.withOpacity(0.41)));
  const second = new Box()
    .flow("column")
    .w(40)
    .h(40)
    .focusWithin(new Style().background(Color.accent.withOpacity(0.42)));
  try {
    app.root.remove(app.child);
    app.root.children([first, second]);
    first.child(
      app.child.tabIndex(0).focusWithin(new Style().background(Color.accent.withOpacity(0.43))),
    );
    app.root.flush();
    expect(
      app.renderer.requestFocus(app.tree, {
        token: 1,
        id: app.child.id,
        focusVisible: true,
      }),
    ).toBe("confirmed");
    app.tree.flush();
    expect(app.tree.layout.get(first.id).paint.background).toEqual({
      token: "accent",
      opacity: 0.41,
    });
    expect(app.tree.layout.get(app.child.id).paint.background).toEqual({
      token: "accent",
      opacity: 0.43,
    });
    expect(app.tree.layout.get(second.id).paint.background).toBeUndefined();

    second.child(app.child).flush();
    expect(app.tree.focus).toBe(app.child.id);
    app.tree.flush();
    expect(app.tree.layout.get(first.id).paint.background).toBeUndefined();
    expect(app.tree.layout.get(second.id).paint.background).toEqual({
      token: "accent",
      opacity: 0.42,
    });
    expect(app.tree.layout.get(app.child.id).paint.background).toEqual({
      token: "accent",
      opacity: 0.43,
    });

    second.hidden().flush();
    expect(app.tree.focus).toBeNull();
    app.tree.flush();
    expect(app.tree.layout.get(second.id).paint.background).toBeUndefined();
    expect(app.tree.layout.get(app.child.id).paint.background).toBeUndefined();
  } finally {
    app.dispose();
  }
});

test("pointer cursor follows an authored geometric leaf and retires on owner leave", () => {
  const app = fixture();
  try {
    app.child.cursor("crosshair").flush();
    app.renderer.pointer(app.tree, { type: "move", x: 5, y: 5, pointerId: 31 });
    expect(app.tree.hover).toBeNull();
    expect(app.renderer.pointerCursor(app.tree)).toBe("crosshair");
    expect(app.renderer.pointerLeave(app.tree, 32)).toBe(false);
    expect(app.renderer.pointerCursor(app.tree)).toBe("crosshair");
    expect(app.renderer.pointerLeave(app.tree, 31)).toBe(true);
    expect(app.renderer.pointerCursor(app.tree)).toBeNull();
    app.mounted.dispose();
    expect(app.renderer.pointerCursor(app.tree)).toBeNull();
  } finally {
    app.dispose();
  }
});

test("the prepared cursor path is reused and retired after a scene change", () => {
  const app = fixture();
  try {
    app.child.cursor("crosshair").flush();
    app.renderer.pointer(app.tree, { type: "move", x: 5, y: 5, pointerId: 41 });
    const originalFlush = app.tree.flush.bind(app.tree);
    let flushes = 0;
    app.tree.flush = () => {
      flushes++;
      originalFlush();
    };
    try {
      expect(app.renderer.pointerCursor(app.tree)).toBe("crosshair");
      expect(flushes).toBe(1); // the prepared path avoids a second observation
      app.child.cursor("wait").flush();
      flushes = 0;
      expect(app.renderer.pointerCursor(app.tree)).toBe("wait");
      expect(flushes).toBeGreaterThan(1);
      app.child.hidden(true).flush();
      expect(app.renderer.pointerCursor(app.tree)).toBeNull();
    } finally {
      app.tree.flush = originalFlush;
    }
  } finally {
    app.dispose();
  }
});

test("a stationary pointer resolves a fresh cursor after root placement changes", () => {
  const app = fixture();
  try {
    app.child.cursor("crosshair").flush();
    app.renderer.pointer(app.tree, { type: "move", x: 5, y: 5, pointerId: 41 });
    expect(app.renderer.pointerCursor(app.tree)).toBe("crosshair");
    const observation = app.tree.pointerPresentation;
    app.tree.authoredLeft = 30;
    // No draw or new pointer observation between the move and the query.
    expect(app.renderer.pointerCursor(app.tree)).toBeNull();
    expect(app.tree.pointerPresentation).toBe(observation);
    app.tree.authoredLeft = 0;
    expect(app.renderer.pointerCursor(app.tree)).toBe("crosshair");
  } finally {
    app.dispose();
  }
});

test("a reentrant outside-press pointer observation supersedes the older hover", () => {
  const app = fixture();
  try {
    const sibling = new Box().flow("column").w(20).h(20);
    app.root.child(sibling);
    app.child.onPointer(() => {});
    app.child.onOutsidePressEvent(() => {
      app.renderer.pointer(app.tree, { type: "move", x: 5, y: 5, pointerId: 42 });
    });
    app.root.flush();

    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 25, pointerId: 41 });

    expect(app.tree.hover).toBe(app.child.id);
    expect(app.tree.hoverPointerId).toBe(42);
    expect(app.tree.presentationPath).toEqual([app.child.id, app.root.id]);
    app.renderer.pointer(app.tree, { type: "cancel", x: 5, y: 25, pointerId: 41 });
  } finally {
    app.dispose();
  }
});

test("outside-press removal invalidates the captured physical press path", () => {
  const app = fixture();
  let presses = 0;
  try {
    const sibling = new Box()
      .flow("column")
      .w(20)
      .h(20)
      .onOutsidePressEvent(() => {
        app.root.remove(app.child);
        app.root.flush();
      });
    app.root.child(sibling);
    app.child.onPressEvent(() => presses++);
    app.root.flush();

    expect(() =>
      app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, pointerId: 44 }),
    ).not.toThrow();
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5, pointerId: 44 });
    expect(presses).toBe(0);
  } finally {
    app.dispose();
  }
});

test("a non-interactive foreground box blocks a covered button until pointer passthrough", () => {
  const app = fixture();
  let presses = 0;
  try {
    app.child.onClick(() => {
      presses++;
    });
    const cover = new Box().flow("column").absolute().left(0).top(0).w(20).h(20);
    app.root.child(cover).flush();
    const click = () => {
      app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5 });
      app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5 });
    };
    click();
    expect(presses).toBe(0);
    cover.noPointer().flush();
    click();
    expect(presses).toBe(1);
  } finally {
    app.dispose();
  }
});

test("outside-press teardown stops further callbacks and pointer delivery", () => {
  const app = fixture();
  const calls: string[] = [];
  app.root.onOutsidePressEvent(() => {
    calls.push("root");
    app.mounted.dispose();
  });
  app.child.onOutsidePressEvent(() => {
    calls.push("child");
  });
  try {
    app.root.flush();
    app.renderer.pointer(app.tree, { type: "down", x: 150, y: 150 });
    expect(calls).toEqual(["root"]);
    expect(app.tree.stopped).toBe(true);
    expect(app.tree.activePointers.size).toBe(0);
  } finally {
    app.dispose();
  }
});

test("capture routes streams outside bounds and is released automatically on up", () => {
  const app = fixture(),
    samples: Pointer[] = [];
  try {
    app.child.onPointer((sample) => {
      if (sample.phase !== "enter" && sample.phase !== "leave") samples.push(sample);
      if (sample.phase === "down") app.child.capturePointer(sample.pointerId);
    });
    app.root.flush();
    app.renderer.pointer(app.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 8,
      pointerType: "pen",
      pressure: 0.8,
    });
    app.renderer.pointer(app.tree, { type: "move", x: 120, y: 80, pointerId: 8 });
    app.renderer.pointer(app.tree, { type: "up", x: 120, y: 80, pointerId: 8 });
    expect(samples.map((sample) => sample.phase)).toEqual(["down", "move", "up"]);
    expect(samples[0]).toMatchObject({
      pointerId: 8,
      pointerType: "pen",
      pressure: 0.8,
      buttons: 1,
    });
    expect(samples[1]).toMatchObject({ movementX: 115, movementY: 75, clientX: 120 });
    expect(samples[2].buttons).toBe(0);
    expect(samples.map((sample) => sample.pointerType)).toEqual(["pen", "pen", "pen"]);
    expect(app.tree.captures.size).toBe(0);
    expect(app.tree.activePointers.size).toBe(0);
    expect(() => app.child.capturePointer(8)).toThrow("not active");
  } finally {
    app.dispose();
  }
});

test("physical stream facts stay separate from logical capture and loss cancels once", () => {
  const app = fixture();
  const phases: string[] = [];
  try {
    app.child.onPointer((sample) => {
      if (sample.phase !== "enter" && sample.phase !== "leave") phases.push(sample.phase);
      if (sample.phase === "down" && sample.pointerId === 18)
        app.child.capturePointer(sample.pointerId);
    });
    app.root.flush();
    app.renderer.pointer(app.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 18,
      streamCapture: "confirmed",
    });
    expect(app.tree.pointerStreamCaptures.get(18)).toBe("confirmed");
    expect(app.tree.captures.get(18)?.id).toBe(app.child.id);
    app.renderer.pointer(app.tree, {
      type: "cancel",
      x: 50,
      y: 50,
      pointerId: 18,
      streamCapture: "lost",
    });
    expect(phases).toEqual(["down", "cancel"]);
    expect(app.tree.pointerStreamCaptures.has(18)).toBe(false);
    expect(app.tree.captures.has(18)).toBe(false);

    let refusedInside = 0;
    app.child.onPointer((sample) => {
      if (sample.pointerId === 19 && sample.phase !== "enter" && sample.phase !== "leave")
        refusedInside++;
    });
    app.renderer.pointer(app.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 19,
      streamCapture: "refused",
    });
    expect(app.tree.pointerStreamCaptures.get(19)).toBe("refused");
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5, pointerId: 19 });
    expect(refusedInside).toBe(2);
    expect(app.tree.pointerStreamCaptures.has(19)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("lost transport after a completed up is ignored instead of canceling twice", () => {
  const app = fixture();
  const phases: string[] = [];
  try {
    app.child.onPointer(
      (sample) => sample.phase !== "enter" && sample.phase !== "leave" && phases.push(sample.phase),
    );
    app.root.flush();
    app.renderer.pointer(app.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 20,
      streamCapture: "confirmed",
    });
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5, pointerId: 20 });
    app.renderer.pointer(app.tree, {
      type: "cancel",
      x: 5,
      y: 5,
      pointerId: 20,
      streamCapture: "lost",
    });
    expect(phases).toEqual(["down", "up"]);
    expect(app.tree.pointerStreamCaptures.has(20)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("an aborted throwing pointer callback clears logical and transport state without redelivery", () => {
  const app = fixture();
  const phases: string[] = [];
  let throwOnce = true;
  try {
    app.child.onPointer((sample) => {
      if (sample.phase !== "enter" && sample.phase !== "leave") phases.push(sample.phase);
      if (sample.phase === "down") app.child.capturePointer(sample.pointerId);
      if (sample.phase === "up" && throwOnce) {
        throwOnce = false;
        throw new Error("injected terminal callback failure");
      }
    });
    app.root.flush();
    app.renderer.pointer(app.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 21,
      streamCapture: "confirmed",
    });
    expect(() =>
      app.renderer.pointer(app.tree, { type: "up", x: 50, y: 50, pointerId: 21 }),
    ).toThrow("injected terminal callback failure");
    app.renderer.pointer(app.tree, {
      type: "cancel",
      x: 50,
      y: 50,
      pointerId: 21,
      streamCapture: "lost",
    });
    expect(phases).toEqual(["down", "up"]);
    expect(app.tree.captures.has(21)).toBe(false);
    expect(app.tree.activePointers.has(21)).toBe(false);
    expect(app.tree.pointerSamples.has(21)).toBe(false);
    expect(app.tree.pointerStreamCaptures.has(21)).toBe(false);
    app.renderer.pointer(app.tree, {
      type: "down",
      x: 5,
      y: 5,
      pointerId: 22,
      streamCapture: "confirmed",
    });
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5, pointerId: 22 });
    expect(phases.slice(-2)).toEqual(["down", "up"]);
  } finally {
    app.dispose();
  }
});

test("a throwing pointer callback preserves its nested same-id replacement stream", () => {
  const app = fixture();
  const phases: string[] = [];
  let replace = true;
  try {
    app.child.onPointer((sample) => {
      if (sample.phase !== "enter" && sample.phase !== "leave") phases.push(sample.phase);
      if (!replace || sample.phase !== "down") return;
      replace = false;
      app.renderer.pointer(app.tree, {
        type: "up",
        x: 5,
        y: 5,
        pointerId: 23,
        button: 0,
        buttons: 0,
      });
      app.renderer.pointer(app.tree, {
        type: "down",
        x: 5,
        y: 5,
        pointerId: 23,
        button: 0,
        buttons: 1,
        streamCapture: "confirmed",
      });
      throw new Error("outer pointer failed after replacement");
    });
    app.root.flush();

    expect(() =>
      app.renderer.pointer(app.tree, {
        type: "down",
        x: 5,
        y: 5,
        pointerId: 23,
        button: 0,
        buttons: 1,
        streamCapture: "confirmed",
      }),
    ).toThrow("outer pointer failed after replacement");
    expect(app.tree.pointerLifetimes.has(23)).toBe(true);
    expect(app.tree.pointerSamples.get(23)?.buttons).toBe(1);

    app.renderer.pointer(app.tree, {
      type: "up",
      x: 5,
      y: 5,
      pointerId: 23,
      button: 0,
      buttons: 0,
    });
    expect(phases).toEqual(["down", "up", "down", "up"]);
    expect(app.tree.pointerLifetimes.has(23)).toBe(false);
    expect(app.tree.pointerSamples.has(23)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("a nested move does not shield the original throwing stream from cleanup", () => {
  const app = fixture();
  const phases: string[] = [];
  let failOuter = true;
  try {
    app.child.onPointer((sample) => {
      if (sample.phase !== "enter" && sample.phase !== "leave") phases.push(sample.phase);
      if (!failOuter || sample.phase !== "down") return;
      failOuter = false;
      app.child.capturePointer(sample.pointerId);
      app.renderer.pointer(app.tree, {
        type: "move",
        x: 6,
        y: 6,
        pointerId: 24,
        buttons: 1,
      });
      throw new Error("outer pointer failed after nested move");
    });
    app.root.flush();

    expect(() =>
      app.renderer.pointer(app.tree, {
        type: "down",
        x: 5,
        y: 5,
        pointerId: 24,
        button: 0,
        buttons: 1,
        streamCapture: "confirmed",
      }),
    ).toThrow("outer pointer failed after nested move");
    expect(phases).toEqual(["down", "move"]);
    expect(app.tree.pointerLifetimes.has(24)).toBe(false);
    expect(app.tree.pointerSamples.has(24)).toBe(false);
    expect(app.tree.pointerStreamCaptures.has(24)).toBe(false);
    expect(app.tree.activePointers.has(24)).toBe(false);
    expect(app.tree.captures.has(24)).toBe(false);
    expect(app.tree.pointerId).toBeNull();

    app.renderer.pointer(app.tree, {
      type: "cancel",
      x: 6,
      y: 6,
      pointerId: 24,
      streamCapture: "lost",
    });
    expect(phases).toEqual(["down", "move"]);
  } finally {
    app.dispose();
  }
});

test("an ignored nested delivery does not shield a throwing stream from cleanup", () => {
  const app = fixture();
  let nestedHandled = true;
  try {
    app.child.onPointer((sample) => {
      if (sample.phase !== "down") return;
      app.tree.pointerStreamCaptures.delete(sample.pointerId);
      nestedHandled = app.renderer.pointer(app.tree, {
        type: "move",
        x: 6,
        y: 6,
        pointerId: 25,
        buttons: 1,
        streamCapture: "lost",
      }).handled;
      throw new Error("outer pointer failed after ignored delivery");
    });
    app.root.flush();

    expect(() =>
      app.renderer.pointer(app.tree, {
        type: "down",
        x: 5,
        y: 5,
        pointerId: 25,
        button: 0,
        buttons: 1,
        streamCapture: "confirmed",
      }),
    ).toThrow("outer pointer failed after ignored delivery");
    expect(nestedHandled).toBe(false);
    expect(app.tree.pointerLifetimes.has(25)).toBe(false);
    expect(app.tree.pointerSamples.has(25)).toBe(false);
    expect(app.tree.activePointers.has(25)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("only the capture owner can release and hiding it cancels the stream", () => {
  const app = fixture(),
    phases: string[] = [];
  try {
    app.child.onPointer((sample) => {
      if (sample.phase !== "enter" && sample.phase !== "leave") phases.push(sample.phase);
      if (sample.phase === "down") app.child.capturePointer(sample.pointerId);
    });
    app.root.flush();
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5 });
    app.root.releasePointer(1);
    expect(app.tree.captures.size).toBe(1);
    app.child.releasePointer(1);
    app.renderer.pointer(app.tree, { type: "move", x: 80, y: 80 });
    expect(phases).toEqual(["down"]);
    app.child.capturePointer(1);
    app.renderer.apply(app.tree, [{ type: "layout", id: app.child.id, changes: { hidden: true } }]);
    expect(phases).toEqual(["down", "cancel"]);
    expect(app.tree.captures.size).toBe(0);
    expect(app.tree.activePointers.size).toBe(0);
  } finally {
    app.dispose();
  }
});

test("disposal from a pointer callback leaves no captured or pending input", () => {
  const app = fixture();
  try {
    app.child.onPointer((sample) => {
      if (sample.phase === "down") {
        app.child.capturePointer(sample.pointerId);
        app.mounted.dispose();
      }
    });
    app.root.flush();
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5 });
    expect(app.tree.stopped).toBe(true);
    expect(app.tree.captures.size).toBe(0);
    expect(app.tree.pointerSamples.size).toBe(0);
    expect(app.tree.activePointers.size).toBe(0);
  } finally {
    app.dispose();
  }
});

test("keyboard samples preserve up/down metadata and suppress composing default actions", () => {
  const app = fixture();
  const events: Extract<WidgetEvent, { type: "key" }>[] = [];
  app.child.onKeyEvent((event) => {
    events.push(event);
  });
  app.child.focus();
  const sample = {
    kind: "down" as const,
    key: "Enter",
    code: "NumpadEnter",
    keyCode: 13,
    location: 3,
    repeat: true,
    composing: false,
    modifiers: { shift: true, ctrl: false, alt: false, meta: false },
  };
  try {
    expect(app.renderer.keySample(app.tree, sample)).toBe(false);
    expect(events.at(-1)).toMatchObject(sample);
    expect(app.renderer.keySample(app.tree, { ...sample, kind: "up" })).toBe(false);
    expect(events.at(-1)).toMatchObject({ ...sample, kind: "up" });
    expect(app.renderer.keySample(app.tree, { ...sample, composing: true })).toBe(false);
    expect(events.at(-1)?.composing).toBe(true);
    app.child.onKeyEvent(() => ({ type: "prevent-default" }));
    expect(app.renderer.keySample(app.tree, { ...sample, kind: "up" })).toBe(true);
  } finally {
    app.dispose();
  }
});

test("a key handler can dispose its mount and suppress stale default key actions", () => {
  const app = fixture();
  let semanticKeys = 0;
  try {
    app.child.onKeyEvent(() => {
      semanticKeys++;
      app.mounted.dispose();
    });
    app.child.focus();
    // `true` records suppression of the invalidated native/default route; it
    // does not mean a trailing renderer default ran after semantic disposal.
    expect(app.renderer.key(app.tree, "Tab")).toBe(true);
    expect(semanticKeys).toBe(1);
    expect(app.tree.stopped).toBe(true);
  } finally {
    app.dispose();
  }
});

test("Space arms a button until keyup and cancels on focus, disabling, and consumption", () => {
  const app = fixture();
  const button = new Button().w(20).h(20);
  let presses = 0;
  button.onClick(() => {
    presses++;
  });
  app.root.child(button);
  app.root.flush();
  button.focus();
  const down = {
    kind: "down" as const,
    key: " ",
    code: "Space",
    repeat: false,
    composing: false,
    modifiers: { shift: false, ctrl: false, alt: false, meta: false },
  };
  const up = { ...down, kind: "up" as const };
  try {
    const focused = app.pixels();
    expect(app.renderer.keySample(app.tree, down)).toBe(true);
    expect(presses).toBe(0);
    const pressed = app.pixels();
    expect(pressed).not.toEqual(focused);
    app.renderer.keySample(app.tree, { ...down, repeat: true });
    expect(presses).toBe(0);
    expect(app.pixels()).toEqual(pressed);
    app.renderer.keySample(app.tree, up);
    expect(presses).toBe(1);
    expect(app.pixels()).toEqual(focused);
    app.renderer.keySample(app.tree, down);
    app.child.focus();
    app.renderer.keySample(app.tree, up);
    expect(presses).toBe(1);
    button.focus();
    app.renderer.keySample(app.tree, down);
    button.enabled(false);
    app.root.flush();
    app.renderer.keySample(app.tree, up);
    expect(presses).toBe(1);
    button.enabled(true);
    app.root.flush();
    button.focus();
    app.renderer.keySample(app.tree, down);
    button.onKeyEvent((event) => (event.kind === "up" ? { type: "prevent-default" } : undefined));
    app.renderer.keySample(app.tree, up);
    expect(presses).toBe(1);
  } finally {
    app.dispose();
  }
});

test("captured Button ineligibility emits one semantic cancel", () => {
  const app = fixture();
  const button = new Button().w(20).h(20);
  const phases: string[] = [];
  button.onPointer((event) => {
    if (event.phase !== "enter" && event.phase !== "leave") phases.push(event.phase);
    if (event.phase === "down") button.capturePointer(event.pointerId);
  });
  app.root.child(button).flush();
  try {
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 25, pointerId: 12 });
    button.enabled(false).flush();
    expect(phases).toEqual(["down", "cancel"]);
  } finally {
    app.dispose();
  }
});

test("hover boundaries enter ancestors first, leave descendants first and never bubble", () => {
  const app = fixture();
  const changes: string[] = [];
  const samples: unknown[] = [];
  const sibling = new Box().flow("column").w(20).h(20);
  app.root.onHoverChange((hovered) => changes.push(`root:${String(hovered)}`));
  app.child.onHoverChange((hovered, sample) => {
    changes.push(`child:${String(hovered)}`);
    samples.push(sample);
  });
  sibling.onHoverChange((hovered) => changes.push(`sibling:${String(hovered)}`));
  try {
    app.root.child(sibling).flush();
    app.renderer.pointer(app.tree, { type: "move", x: 5, y: 5 });
    app.renderer.pointer(app.tree, { type: "move", x: 6, y: 6 });
    app.renderer.pointer(app.tree, { type: "move", x: 5, y: 25 });
    app.renderer.pointerLeave(app.tree, 1);
    expect(changes).toEqual([
      "root:true",
      "child:true",
      "child:false",
      "sibling:true",
      "sibling:false",
      "root:false",
    ]);
    expect(samples).toEqual([
      { x: 5, y: 5 },
      { x: 5, y: 25 },
    ]);
  } finally {
    app.dispose();
  }
});

test("hover callbacks removing an entered child or disposing its root stop stale delivery", () => {
  for (const disposeRoot of [false, true]) {
    const app = fixture();
    let childCalls = 0;
    app.child.onPointerEvent(() => childCalls++);
    app.root.onHoverChange((hovered) => {
      if (!hovered) return;
      if (disposeRoot) app.mounted.dispose();
      else app.child.dispose();
    });
    try {
      app.root.flush();
      expect(() => app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5 })).not.toThrow();
      expect(childCalls).toBe(0);
    } finally {
      app.dispose();
    }
  }
});

test("reentrant hover moves supersede pending boundaries and the outer pointer down", () => {
  const app = fixture();
  const changes: string[] = [];
  const sibling = new Box()
    .flow("column")
    .w(20)
    .h(20)
    .onHoverChange((hovered) => changes.push(`sibling:${String(hovered)}`));
  app.child.onHoverChange((hovered) => {
    changes.push(`child:${String(hovered)}`);
    if (hovered) app.renderer.pointer(app.tree, { type: "move", x: 5, y: 25, pointerId: 1 });
  });
  let downs = 0;
  app.child.onPointerEvent((event) => {
    if (event.phase === "down") downs++;
  });
  try {
    app.root.child(sibling).flush();
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5 });
    expect(changes).toEqual(["child:true", "child:false", "sibling:true"]);
    expect(downs).toBe(0);
    expect(app.tree.presentationPath).toEqual([sibling.id, app.root.id]);
    expect(app.tree.pressed).toBeNull();
  } finally {
    app.dispose();
  }
});

test("hover cancellation preserves a same-id observation reacquired by a leave callback", () => {
  const app = fixture();
  let reacquire = false;
  const changes: boolean[] = [];
  app.child.onHoverChange((hovered) => {
    changes.push(hovered);
    if (!hovered && reacquire)
      app.renderer.pointer(app.tree, { type: "move", x: 5, y: 5, pointerId: 9 });
  });
  try {
    app.root.flush();
    app.renderer.pointer(app.tree, { type: "move", x: 5, y: 5, pointerId: 9 });
    const original = app.tree.pointerPresentation;
    reacquire = true;
    app.renderer.cancelHostInput(app.tree, { type: "session" });
    expect(changes).toEqual([true, false, true]);
    expect(app.tree.pointerPresentation).not.toBe(original);
    expect(app.tree.pointerPresentation?.pointerId).toBe(9);
    expect(app.tree.hover).toBe(app.child.id);
    expect(app.tree.presentationPath).toEqual([app.child.id, app.root.id]);
  } finally {
    app.dispose();
  }
});

test("secondary context press follows down before up through the shared context route", () => {
  const app = fixture();
  const order: string[] = [];
  const contexts: Extract<WidgetEvent, { type: "context-press" }>[] = [];
  const keys = { shift: true, ctrl: false, alt: true, meta: false };
  try {
    app.child.onPointer((event) => {
      if (event.phase === "down" || event.phase === "up") order.push(event.phase);
      return { type: "prevent-default" };
    });
    widgetKernel(app.child).onPressEvent(() => {
      order.push("press");
    });
    widgetKernel(app.root).onContextPressEvent((event) => {
      order.push("capture");
      contexts.push(event);
    }, "capture");
    app.child.onRightClick((event) => {
      order.push("context");
      expect(event.x).toBe(5);
      expect(event.y).toBe(6);
      expect(event.bounds).toEqual(app.tree.visualRect(app.child.id));
      expect(event.modifiers).toEqual(keys);
    });
    widgetKernel(app.root).onContextPressEvent(() => {
      order.push("bubble");
    });
    app.root.flush();
    const result = app.renderer.pointer(app.tree, {
      type: "down",
      x: 5,
      y: 6,
      pointerId: 60,
      button: 2,
      buttons: 2,
      pointerType: "mouse",
      modifiers: keys,
    });
    expect(order).toEqual(["down", "capture", "context", "bubble"]);
    expect(contexts).toEqual([
      {
        type: "context-press",
        id: app.child.id,
        clientX: 5,
        clientY: 6,
        modifiers: keys,
      },
    ]);
    expect(result).toEqual({
      handled: true,
      response: { type: "prevent-default" },
      nativeDefault: "suppress",
    });
    app.renderer.pointer(app.tree, {
      type: "up",
      x: 5,
      y: 6,
      pointerId: 60,
      button: 2,
      buttons: 0,
    });
    expect(order).toEqual(["down", "capture", "context", "bubble", "up"]);
    expect(app.tree.pointerLifetimes.has(60)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("a touch host's secondary press (a long press) takes the shared context route", () => {
  const app = fixture();
  const order: string[] = [];
  try {
    widgetKernel(app.child).onPressEvent(() => {
      order.push("press");
    });
    app.child.onRightClick((event) => {
      order.push("context");
      expect(event.x).toBe(5);
      expect(event.y).toBe(6);
    });
    app.root.flush();
    const result = app.renderer.pointer(app.tree, {
      type: "down",
      x: 5,
      y: 6,
      pointerId: 70,
      button: 2,
      buttons: 2,
      pointerType: "touch",
    });
    expect(order).toEqual(["context"]);
    expect(result.nativeDefault).toBe("suppress");
    app.renderer.pointer(app.tree, {
      type: "up",
      x: 5,
      y: 6,
      pointerId: 70,
      button: 2,
      buttons: 0,
      pointerType: "touch",
    });
    // A secondary press never activates the primary.
    expect(order).toEqual(["context"]);
    expect(app.tree.pointerLifetimes.has(70)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("context-only geometric leaves own secondary intent without primary activation", () => {
  const app = fixture();
  const seen: string[] = [];
  try {
    app.child.onRightClick(() => {
      seen.push("child");
      return { type: "consume" };
    });
    app.root.onRightClick(() => {
      seen.push("root");
    });
    app.root.flush();
    const result = app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, button: 2 });
    expect(seen).toEqual(["child"]);
    expect(result).toEqual({
      handled: true,
      response: { type: "consume" },
      nativeDefault: "suppress",
    });
    expect(app.tree.pressed).toBeNull();
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5, button: 2 });
    expect(seen).toEqual(["child"]);
  } finally {
    app.dispose();
  }
});

test("secondary context uses capture acquired during down even when down is consumed", () => {
  const app = fixture();
  const seen: string[] = [];
  try {
    app.child.onPointer((event) => {
      if (event.phase === "down") {
        app.root.capturePointer(event.pointerId);
        return { type: "consume" };
      }
    });
    app.child.onRightClick(() => {
      seen.push("child");
    });
    app.root.onRightClick(() => {
      seen.push("root");
    });
    app.root.flush();
    const result = app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, button: 2 });
    expect(seen).toEqual(["root"]);
    expect(result.response).toEqual({ type: "consume" });
    expect(app.tree.captures.get(1)?.id).toBe(app.root.id);
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5, button: 2 });
    expect(app.tree.captures.size).toBe(0);
  } finally {
    app.dispose();
  }
});

// A touch secondary is a touch host's long press (touch-gestures.ts): a
// finger reports no second button of its own.
test("only a secondary mouse, pen or touch down emits pointer-derived context intent", () => {
  const app = fixture();
  let contexts = 0;
  try {
    app.child.onRightClick(() => {
      contexts++;
    });
    app.root.flush();
    for (const pointerType of ["mouse", "pen", "touch", "unknown"] as const) {
      for (const button of [0, 1, 2, 5]) {
        const before = contexts;
        app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, pointerType, button });
        expect(contexts - before).toBe(button === 2 && pointerType !== "unknown" ? 1 : 0);
        const afterDown = contexts;
        app.renderer.pointer(app.tree, { type: "move", x: 6, y: 5, pointerType, button });
        app.renderer.pointer(app.tree, { type: "cancel", x: 6, y: 5, pointerType, button });
        app.renderer.pointer(app.tree, { type: "up", x: 6, y: 5, pointerType, button });
        expect(contexts).toBe(afterDown);
      }
    }
  } finally {
    app.dispose();
  }
});

for (const interruption of ["cancel", "remove", "hide", "move", "dispose"] as const) {
  test(`secondary context stops after pointer-down ${interruption}`, () => {
    const app = fixture();
    let contexts = 0;
    try {
      app.child.onRightClick(() => {
        contexts++;
      });
      app.root.onRightClick(() => {
        contexts++;
      });
      app.child.onPointer((event) => {
        if (event.phase !== "down") return;
        if (interruption === "cancel")
          app.renderer.cancelHostInput(app.tree, { type: "pointer", pointerId: event.pointerId });
        if (interruption === "remove") {
          app.root.remove(app.child);
          app.root.flush();
        }
        if (interruption === "hide") app.child.hidden(true).flush();
        if (interruption === "move")
          app.renderer.pointer(app.tree, {
            type: "move",
            x: 50,
            y: 50,
            pointerId: event.pointerId,
          });
        if (interruption === "dispose") app.mounted.dispose();
      });
      app.root.flush();
      app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, pointerId: 61, button: 2 });
      expect(contexts).toBe(0);
      if (interruption === "cancel" || interruption === "dispose")
        expect(app.tree.pointerLifetimes.has(61)).toBe(false);
      if (interruption === "move") expect(app.tree.pointerPresentation?.x).toBe(50);
    } finally {
      app.dispose();
    }
  });
}

test("outside-press cancellation cannot resurrect a secondary stream or emit context", () => {
  const app = fixture();
  let contexts = 0;
  try {
    app.child.onRightClick(() => {
      contexts++;
    });
    app.root
      .child(
        new Box()
          .flow("column")
          .w(20)
          .h(20)
          .onOutsidePress(() => {
            app.renderer.cancelHostInput(app.tree, { type: "pointer", pointerId: 62 });
          }),
      )
      .flush();
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, pointerId: 62, button: 2 });
    expect(contexts).toBe(0);
    expect(app.tree.activePointers.has(62)).toBe(false);
    expect(app.tree.pointerLifetimes.has(62)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("throwing context callback preserves the exact replacement pointer acquisition", () => {
  const app = fixture();
  const phases: string[] = [];
  let contexts = 0;
  let replacement: unknown;
  let capture: unknown;
  try {
    app.child.onPointer((event) => {
      if (event.phase !== "enter" && event.phase !== "leave") phases.push(event.phase);
      if (event.phase === "down") app.child.capturePointer(event.pointerId);
    });
    app.child.onRightClick(() => {
      contexts++;
      app.renderer.cancelHostInput(app.tree, { type: "pointer", pointerId: 63 });
      app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, pointerId: 63, button: 0 });
      replacement = app.tree.pointerLifetimes.get(63);
      capture = app.tree.captures.get(63);
      throw new Error("context failed after replacement");
    });
    app.root.flush();
    expect(() =>
      app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, pointerId: 63, button: 2 }),
    ).toThrow("context failed after replacement");
    expect(contexts).toBe(1);
    expect(phases).toEqual(["down", "cancel", "down"]);
    expect(replacement).toBeDefined();
    expect(app.tree.pointerLifetimes.get(63)).toBe(replacement);
    expect(app.tree.captures.get(63)).toBe(capture);
    expect(app.tree.pointerSamples.get(63)?.buttons).toBe(1);
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5, pointerId: 63, button: 0 });
    expect(phases).toEqual(["down", "cancel", "down", "up"]);
    expect(app.tree.pointerLifetimes.has(63)).toBe(false);
    expect(app.tree.captures.has(63)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("a replacement root acquired during secondary down receives no stale context intent", () => {
  const app = fixture();
  const nextRoot = new Box().flow("column").w(100).h(100);
  const nextChild = new Box().flow("column").w(20).h(20);
  nextRoot.child(nextChild);
  let replacement: ReturnType<typeof app.root.mount> | undefined;
  let contexts = 0;
  try {
    app.child.onRightClick(() => {
      contexts++;
    });
    nextChild
      .onRightClick(() => {
        contexts++;
      })
      .onPointer(() => {});
    app.child.onPointer((event) => {
      if (event.phase !== "down") return;
      app.mounted.dispose();
      replacement = nextRoot.mount(app.renderer, app.tree.target);
      app.renderer.pointer(app.renderer.tree(nextRoot.id), {
        type: "move",
        x: 5,
        y: 5,
        pointerId: 64,
      });
    });
    app.root.flush();
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, pointerId: 64, button: 2 });
    const current = app.renderer.tree(nextRoot.id);
    expect(current).not.toBe(app.tree);
    expect(contexts).toBe(0);
    expect(current.pointerPresentation?.pointerId).toBe(64);
    expect(current.hover).toBe(nextChild.id);
    expect(app.tree.pointerLifetimes.size).toBe(0);
  } finally {
    replacement?.dispose();
    app.dispose();
  }
});

test("a throwing context callback retires only its original pointer stream", () => {
  const app = fixture();
  try {
    app.child.onPointer((event) => {
      if (event.phase === "down") app.child.capturePointer(event.pointerId);
    });
    app.child.onRightClick(() => {
      throw new Error("context failed");
    });
    app.root.flush();
    expect(() =>
      app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, pointerId: 65, button: 2 }),
    ).toThrow("context failed");
    expect(app.tree.pointerLifetimes.has(65)).toBe(false);
    expect(app.tree.activePointers.has(65)).toBe(false);
    expect(app.tree.captures.has(65)).toBe(false);
    expect(app.tree.pointerSamples.has(65)).toBe(false);
    expect(app.tree.pointerStreamCaptures.has(65)).toBe(false);
  } finally {
    app.dispose();
  }
});

test("hiding the physical leaf cannot redirect pending context intent to its ancestor", () => {
  const app = fixture();
  let contexts = 0;
  try {
    app.root.onRightClick(() => {
      contexts++;
    });
    app.child.onPointer((event) => {
      if (event.phase === "down") app.child.hidden(true).flush();
    });
    app.root.flush();
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5, button: 2 });
    expect(contexts).toBe(0);
  } finally {
    app.dispose();
  }
});

test("disabled button recipes retain hover geometry without activating", () => {
  const app = fixture();
  const phases: string[] = [];
  let presses = 0;
  try {
    const button = new Button().look("tool").enabled(false).w(20).h(20).tooltip("Reply");
    button.onPointer((event) => {
      phases.push(event.phase);
    });
    app.root
      .replaceChildren([button])
      .onClick(() => presses++)
      .flush();
    app.renderer.pointer(app.tree, { type: "move", x: 5, y: 5 });
    expect(phases).toContain("enter");
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 5 });
    app.renderer.pointer(app.tree, { type: "up", x: 5, y: 5 });
    expect(presses).toBe(0);
  } finally {
    app.dispose();
  }
});

test("ShadowTree over SkiaWidgetRenderer ignores late capture-pointer after up and preserves active drag capture", async () => {
  const surface = requireFixture(
    kit.MakeSurface(100, 100),
    "skia-pointer.test.ts: expected kit.MakeSurface(100, 100)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const mainRoot = createShadowNode("box");
  const mounted = mainRoot.mount(renderer, {
    kit,
    surface,
    text,
    palette: themePalette("light"),
    scale: 1,
    environment: {
      metrics: {
        viewportWidth: 100,
        viewportHeight: 100,
        containingWidth: 100,
        containingHeight: 100,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  });
  const tree = renderer.tree(mainRoot.id);
  const channel = new MessageChannel();
  let mainSeq = 0;
  let workerSeq = 0;
  let inFlight = 0;
  const workerRootNode = new Box().flow("column").w(100).h(100);
  const workerTarget = new Box().flow("column").w(20).h(20);
  const workerPhases: string[] = [];
  workerTarget.onPointer((sample) => {
    if (sample.phase !== "enter" && sample.phase !== "leave") workerPhases.push(sample.phase);
    if (sample.phase === "down") workerTarget.capturePointer(sample.pointerId);
  });
  workerRootNode.child(workerTarget);

  const shadow = new ShadowTree({
    root: mainRoot,
    overlay: true,
    contentId: workerRootNode.id,
    ref: 1,
    post: (message) => {
      const seq = ++mainSeq;
      inFlight++;
      channel.port1.postMessage({ ...message, seq });
      return seq;
    },
  });
  const remoteRoot = new RemoteRoot(workerRootNode, {
    window: 1,
    overlay: true,
    mirror: {
      state: {
        visible: true,
        minimized: false,
        active: true,
        closed: false,
        collapsed: false,
        maximized: false,
        attention: false,
        notResponding: false,
        offDesktop: false,
        taskButtonHidden: false,
        pinned: false,
        unsaved: false,
      },
      revision: 0,
      frame: null,
    },
    measure: () => ({ type: "none" }),
    post: (message) => {
      const seq = ++workerSeq;
      inFlight++;
      channel.port2.postMessage({ ...message, seq });
      return seq;
    },
  });
  const mainErrors: unknown[] = [];
  channel.port1.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
    inFlight--;
    try {
      switch (data.kind) {
        case "ack":
          shadow.workerAck(data.handled);
          break;
        case "patches":
          shadow.apply(data.batch, data.controlRevision, data.seq);
          break;
        case "command":
          shadow.applyCommand(data.command, data.seq, data.sync);
          break;
      }
    } catch (error) {
      mainErrors.push(error);
    }
  };
  channel.port2.onmessage = ({ data }: MessageEvent<MainMessage>) => {
    inFlight--;
    if (data.kind === "events") {
      for (const { event, route } of data.events) remoteRoot.deliverEvent(event, route);
      remoteRoot.flush();
      inFlight++;
      channel.port2.postMessage({
        kind: "ack",
        seq: ++workerSeq,
        handled: data.seq,
        ran: [0, 0],
      } satisfies WorkerMessage);
    }
  };
  const settle = async () => {
    for (let turn = 0; turn < 20; turn++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (inFlight === 0) break;
    }
    mounted.flush();
  };

  try {
    remoteRoot.attach();
    await settle();

    // 1. Fast click: down + up complete on main before worker replies with
    // capture-pointer(1). Must not throw "Pointer 1 is not active".
    renderer.pointer(tree, { type: "down", x: 5, y: 5, pointerId: 1 });
    renderer.pointer(tree, { type: "up", x: 5, y: 5, pointerId: 1 });
    await settle();
    expect(mainErrors).toEqual([]);
    expect(tree.activePointers.size).toBe(0);
    expect(tree.captures.size).toBe(0);

    // 2. Direct late capture-pointer while pointer 1 is inactive on Skia.
    expect(() => {
      shadow.applyCommand({ type: "capture-pointer", id: workerTarget.id, pointerId: 1 }, 999);
    }).not.toThrow();

    // 3. Active drag: down stays active while worker replies with
    // capture-pointer(1), so capture installs and routes outside-bounds moves.
    workerPhases.length = 0;
    renderer.pointer(tree, { type: "down", x: 5, y: 5, pointerId: 1 });
    await settle();
    expect(mainErrors).toEqual([]);
    expect(tree.captures.get(1)?.id).toBe(shadow.nodeForWorker(workerTarget.id)?.id);

    renderer.pointer(tree, { type: "move", x: 80, y: 80, pointerId: 1 });
    renderer.pointer(tree, { type: "up", x: 80, y: 80, pointerId: 1 });
    await settle();
    expect(workerPhases).toEqual(["down", "move", "up"]);
    expect(tree.captures.size).toBe(0);
    expect(tree.activePointers.size).toBe(0);
  } finally {
    channel.port1.close();
    channel.port2.close();
    remoteRoot.dispose();
    shadow.dispose();
    mounted.dispose();
    surface.delete();
  }
});
