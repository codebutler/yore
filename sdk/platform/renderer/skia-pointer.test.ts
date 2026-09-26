import { Button } from "../../gui/internal/widgets/button.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Column } from "../../gui/internal/widgets/column.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer } from "./skia-renderer.ts";
import { themePalette } from "../theme-palette.ts";
import type { WidgetEvent } from "./types.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});
type Pointer = Extract<WidgetEvent, { type: "pointer" }>;
function fixture() {
  const root = new Column().w(100).h(100),
    child = new Column().w(20).h(20);
  root.child(child);
  const surface = kit.MakeSurface(100, 100)!;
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
          image.readPixels(0, 0, {
            width: 100,
            height: 100,
            colorType: kit.ColorType.RGBA_8888,
            alphaType: kit.AlphaType.Unpremul,
            colorSpace: kit.ColorSpace.SRGB,
          })!,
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

test("outside presses identify non-interactive content and semantic ancestors", () => {
  const app = fixture();
  const outside: Extract<WidgetEvent, { type: "outside-press" }>[] = [];
  try {
    const sibling = new Column().w(20).h(20).controlId("yore-context-menu-forged");
    app.root.child(sibling);
    app.child.onOutsidePress((event) => {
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

test("generic presses retain disabled physical geometry and revalidate after pointer callbacks", () => {
  const app = fixture();
  let presses = 0;
  try {
    app.root.onPress(() => presses++);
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
    const disabledSibling = new Column().w(20).h(20).control({ enabled: false });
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
    .hover((style) => style.bg({ token: "accent", opacity: 0.31 }))
    .parentHover((style) => style.opacity(0.44));
  const sibling = new Column().w(20).h(20);
  try {
    app.root.hover((style) => style.bg({ token: "accent", opacity: 0.29 }));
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
  const newParent = new Column().w(100).h(40);
  try {
    app.child.hover((style) => style.bg({ token: "accent", opacity: 0.32 }));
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
  const first = new Column()
    .w(40)
    .h(40)
    .focusWithin((style) => style.bg({ token: "accent", opacity: 0.41 }));
  const second = new Column()
    .w(40)
    .h(40)
    .focusWithin((style) => style.bg({ token: "accent", opacity: 0.42 }));
  try {
    app.root.remove(app.child);
    app.root.children([first, second]);
    first.child(
      app.child.tabIndex(0).focusWithin((style) => style.bg({ token: "accent", opacity: 0.43 })),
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

test("a reentrant outside-press pointer observation supersedes the older hover", () => {
  const app = fixture();
  try {
    const sibling = new Column().w(20).h(20);
    app.root.child(sibling);
    app.child.onPointer(() => {});
    app.child.onOutsidePress(() => {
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
    const sibling = new Column()
      .w(20)
      .h(20)
      .onOutsidePress(() => {
        app.root.remove(app.child);
        app.root.flush();
      });
    app.root.child(sibling);
    app.child.onPress(() => presses++);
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
    const cover = new Column().absolute().left(0).top(0).w(20).h(20);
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
  app.root.onOutsidePress(() => {
    calls.push("root");
    app.mounted.dispose();
  });
  app.child.onOutsidePress(() => {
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
      samples.push(sample);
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
      phases.push(sample.phase);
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
      if (sample.pointerId === 19) refusedInside++;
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
    app.child.onPointer((sample) => phases.push(sample.phase));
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
      phases.push(sample.phase);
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
      phases.push(sample.phase);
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
      phases.push(sample.phase);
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
      phases.push(sample.phase);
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
    button.disabled(true);
    app.root.flush();
    app.renderer.keySample(app.tree, up);
    expect(presses).toBe(1);
    button.disabled(false);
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
    phases.push(event.phase);
    if (event.phase === "down") button.capturePointer(event.pointerId);
  });
  app.root.child(button).flush();
  try {
    app.renderer.pointer(app.tree, { type: "down", x: 5, y: 25, pointerId: 12 });
    button.disabled().flush();
    expect(phases).toEqual(["down", "cancel"]);
  } finally {
    app.dispose();
  }
});
