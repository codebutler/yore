import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { Color } from "../../sdk/std/color.ts";
import { CORE_FONT_ASSETS, WINDOW_TYPOGRAPHY } from "../../sdk/platform/font-assets.ts";
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../vendor/canvaskit/canvaskit.cjs";
import { Box, Button, Window, Text, Widget } from "../../sdk/gui/toolkit.ts";
import { WindowBody } from "../../sdk/gui/internal/widgets/window-body.ts";
import { WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { TestWidgetNode } from "../../sdk/gui/internal/test-widget-node.ts";
import { Engine } from "./engine.ts";
import { CALC_FRAME_OPTIONS, mountCalc } from "./view.ts";
import { YogaLayoutBox } from "../../sdk/platform/renderer/yoga-layout.ts";
import { SkiaText } from "../../sdk/platform/renderer/skia-text.ts";
import { SkiaWidgetRenderer } from "../../sdk/platform/renderer/skia-renderer.ts";
import { SkiaWidgetRenderer as CoreSkiaWidgetRenderer } from "../../sdk/platform/renderer/skia-renderer-core.ts";
import { EngineSceneLayout } from "../../sdk/platform/renderer/scene-layout-core.ts";
import { wasmYogaEngine } from "../../sdk/platform/renderer/yoga-wasm-engine.ts";
import { layoutWorkerService } from "../../sdk/platform/renderer/renderer-workers.ts";
import { bindStorageHost } from "../../sdk/platform/storage-host.ts";
import { SkiaCapabilityAdmissionError } from "../../sdk/platform/renderer/skia-capability-admission.ts";
import type { ThemePalette } from "../../sdk/platform/renderer/skia-painter.ts";
import { windowFrameNode as frameOf } from "../../sdk/gui/internal/window-frame/frame-node.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";
import { widgetKernel } from "../../sdk/gui/internal/widget-kernel-access.ts";

// Real CanvasKit software rendering, one shared kit per file. Measured on a
// loaded laptop (load avg ~35) at up to 4.3s for the heaviest case; the
// 2-vCPU CI runner took 5-13s for the same tests and tripped bun's 5s default
// on main and on every open PR (Sep 22). The cost is the assertion's own
// raster work, so the timeout covers it rather than the test shrinking.
setDefaultTimeout(30_000);

const kit = await init({
  locateFile: (name) => fileURLToPath(new URL(`../../vendor/canvaskit/${name}`, import.meta.url)),
});
const font = new Uint8Array(
  readFileSync(new URL(`../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
).buffer;
const displayFont = new Uint8Array(
  readFileSync(new URL(`../../${CORE_FONT_ASSETS.display[0].path}`, import.meta.url)),
).buffer;
const foreground = { rgb: [40, 60, 120], opacity: 1 } as const;
const background = { rgb: [242, 246, 250], opacity: 1 } as const;
const palette: ThemePalette = {
  foreground,
  background,
  accent: foreground,
  window: background,
  button: background,
  input: background,
  start: background,
  warning: foreground,
  success: foreground,
  danger: foreground,
  share: foreground,
};

function calculator(renderer: CoreSkiaWidgetRenderer = new SkiaWidgetRenderer()) {
  const text = new SkiaText(kit, { ui: font, mono: font, display: displayFont });
  const surface = requiredFixtureValue(
    kit.MakeSurface(320, 480),
    "apps/calc/skia-renderer.test.ts requires kit.MakeSurface(320, 480)",
  );
  let invalidations = 0;
  const root = new Window({ frame: CALC_FRAME_OPTIONS });
  const target = {
    kit,
    text,
    surface,
    palette,
    invalidate: () => invalidations++,
    scale: 1,
    left: 16,
    top: 16,
    environment: {
      metrics: {
        viewportWidth: 320,
        viewportHeight: 480,
        containingWidth: 320,
        containingHeight: 480,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
      typography: WINDOW_TYPOGRAPHY,
    },
  };
  const mounted = root.mount(renderer, target);
  const engine = new Engine();
  mountCalc(root, engine);
  windowSystem(windowSystem(root).reveal(false).setActive(true)).selectInputLead(true).flush();
  const tree = renderer.tree(windowSystem(root).frameId());
  const button = (label: string) => {
    let id: typeof root.id | undefined;
    tree.scene.walk((node) => {
      if (node.kind === "button" && node.state.content.text === label) id = node.id;
    });
    if (id === undefined) throw new Error(`Missing ${label} button`);
    return id;
  };
  const node = (id: typeof root.id): WidgetNode => {
    const visit = (candidate: WidgetNode): WidgetNode | undefined => {
      if (candidate.id === id) return candidate;
      for (const child of candidate.childNodes) {
        const found = visit(child);
        if (found) return found;
      }
    };
    const found = visit(root);
    if (!found) throw new Error(`Missing mounted widget ${String(id)}`);
    return found;
  };
  const click = (label: string) => {
    root.flush();
    const rect = tree.rect(button(label));
    const point = { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 };
    renderer.pointer(tree, { type: "move", ...point });
    renderer.pointer(tree, { type: "down", ...point });
    renderer.pointer(tree, { type: "up", ...point });
    root.flush();
  };
  return {
    root,
    tree,
    renderer,
    target,
    engine,
    text,
    button,
    node,
    click,
    invalidations: () => invalidations,
    dispose: () => {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

test("Skia rejects invalid initial Window geometry before tree registration or insertion", () => {
  const app = calculator();
  try {
    const invalid = widgetKernel(
      frameOf(new Window({ frame: { name: "direct-invalid" } })),
    ).snapshot();
    const snapshot = {
      ...invalid,
      state: {
        ...invalid.state,
        content: {
          ...invalid.state.content,
          windowFrame: {
            ...requiredFixtureValue(
              invalid.state.content.windowFrame,
              "Skia rejects invalid initial Window geometry before tree registration or insertion requires invalid.state.content.windowFrame",
            ),
            width: Number.NaN,
          },
        },
      },
    };
    expect(() =>
      app.renderer.mount(snapshot, app.target, () => ({ handled: false }), app.tree.inputs),
    ).toThrow("finite");
    expect(() => app.renderer.tree(snapshot.id)).toThrow("No Skia tree mounted");
    expect(() =>
      app.renderer.apply(app.tree, [{ type: "children", id: app.root.id, children: [snapshot] }]),
    ).toThrow("finite");
    expect(app.tree.scene.has(snapshot.id)).toBe(false);
    expect(app.root.frame()).toMatchObject({ left: 16, top: 16 });
    const positioned = new Window({
      frame: { name: "target-position", left: -30, top: -20 },
    });
    const positionedMount = positioned.mount(app.renderer, { ...app.target, left: 22, top: 24 });
    try {
      const frame = positioned.frame();
      expect(frame).toMatchObject({ left: 22, top: 24 });
      expect(frame.width).toBeGreaterThan(0);
      expect(frame.height).toBeGreaterThan(0);
    } finally {
      positionedMount.dispose();
    }
    const invalidTarget = new Window({ frame: { name: "invalid-target" } });
    expect(() => invalidTarget.mount(app.renderer, { ...app.target, left: Number.NaN })).toThrow(
      "Surface left must be finite",
    );
    expect(() => app.renderer.tree(invalidTarget.id)).toThrow("No Skia tree mounted");
  } finally {
    app.dispose();
  }
});

test("Skia rejects unsupported domain surfaces without poisoning later valid controls", () => {
  const app = calculator();
  try {
    let buttons = 0;
    app.tree.scene.walk((node) => {
      if (node.kind === "button") buttons++;
    });
    expect(buttons).toBe(19);

    const editor = new WidgetNode("code-editor");
    expect(() => editor.mount(app.renderer, app.target)).toThrow(SkiaCapabilityAdmissionError);
    expect(editor.lifecycle).toBe("detached");
    expect(() => app.renderer.tree(editor.id)).toThrow(
      `No Skia tree mounted for ${String(editor.id)}`,
    );

    const revision = app.tree.scene.revision;
    const size = app.tree.scene.size;
    const children = [...app.root.childNodes];
    const invalidations = app.invalidations();
    const unsupported = new WidgetNode("media-player");
    expect(() => app.root.append(unsupported)).toThrow(SkiaCapabilityAdmissionError);
    expect(app.root.childNodes).toEqual(children);
    expect(unsupported.parent).toBeNull();
    expect(unsupported.lifecycle).toBe("detached");
    expect(app.tree.scene.revision).toBe(revision);
    expect(app.tree.scene.size).toBe(size);
    expect(app.invalidations()).toBe(invalidations);

    let presses = 0;
    const later = widgetKernel(new Button("Later valid")).onPressEvent(() => presses++);
    app.root.append(later).flush();
    later.activate();
    expect(presses).toBe(1);
    expect(app.tree.scene.has(later.id)).toBe(true);
  } finally {
    app.dispose();
  }
});

test("direct mixed Skia batches reject before scene, resources, or raster change", () => {
  const app = calculator();
  const raster = (): Uint8Array => {
    app.renderer.draw(app.tree);
    const image = app.target.surface.makeImageSnapshot();
    try {
      const bytes = image.encodeToBytes();
      if (!bytes) throw new Error("Could not encode Calculator admission raster");
      return Uint8Array.from(bytes);
    } finally {
      image.delete();
    }
  };
  try {
    const beforeRaster = raster();
    const revision = app.tree.scene.revision;
    const size = app.tree.scene.size;
    const imageJobs = app.tree.imageJobs.size;
    const invalidations = app.invalidations();
    const gap = app.tree.scene.get(app.root.id).state.layout.gap;
    const unsupported = new TestWidgetNode("media-player").snapshot();

    expect(() =>
      app.renderer.apply(app.tree, [
        { type: "layout", id: app.root.id, changes: { gap: 99 } },
        { type: "children", id: app.root.id, children: [unsupported] },
      ]),
    ).toThrow(SkiaCapabilityAdmissionError);

    expect(app.tree.scene.revision).toBe(revision);
    expect(app.tree.scene.size).toBe(size);
    expect(app.tree.scene.has(unsupported.id)).toBe(false);
    expect(app.tree.scene.get(app.root.id).state.layout.gap).toEqual(gap);
    expect(app.tree.imageJobs.size).toBe(imageJobs);
    expect(app.invalidations()).toBe(invalidations);
    expect(raster()).toEqual(beforeRaster);
  } finally {
    app.dispose();
  }
});

test("Skia body sizing targets the owned body and preserves collapsed presentation", () => {
  const app = calculator();
  try {
    const decoy = new WindowBody();
    app.root.boxContent().w(60).h(40).p(5).border(Color.accent, 2);
    app.root.child(decoy).flush();
    const decoyWidth = app.tree.scene.get(decoy.id).state.layout.width;
    const authoredBodyLayout = app.tree.scene.get(app.root.id).state.layout;
    app.root.setGeometry({ width: 250, height: 200 });
    app.root.setBodySize(180.5, 120.5).flush();
    expect(app.tree.layout.windowBodyViewport(app.root.id).width).toBeCloseTo(180.5, 2);
    expect(app.tree.layout.windowBodyViewport(app.root.id).height).toBeCloseTo(120.5, 2);
    expect(app.tree.scene.get(app.root.id).state.layout).toEqual(authoredBodyLayout);
    expect(app.tree.layout.get(app.root.id).rect.width).toBeCloseTo(74, 2);
    const sizedFrame = app.root.frame();
    expect(sizedFrame.width).toBeCloseTo(182.5, 1);
    expect(sizedFrame.height).toBeCloseTo(141.5, 1);
    expect(app.tree.scene.get(decoy.id).state.layout.width).toEqual(decoyWidth);
    windowSystem(app.root).toggleCollapse();
    const collapsed = app.root.frame();
    app.root.setBodySize(200, 140).flush();
    expect(app.root.frame().height).toBe(collapsed.height);
    windowSystem(app.root).toggleCollapse();
    expect(app.tree.layout.windowBodyViewport(app.root.id).width).toBeCloseTo(200, 2);
    expect(app.tree.layout.windowBodyViewport(app.root.id).height).toBeCloseTo(140, 2);
    expect(app.tree.scene.get(app.root.id).state.layout).toEqual(authoredBodyLayout);
    expect(app.root.frame().width).toBeGreaterThan(sizedFrame.width);
    expect(app.root.frame().height).toBeGreaterThan(sizedFrame.height);
    frameOf(app.root).boxContent();
    app.root.flush();
    app.root.setBodySize(160, 100).flush();
    expect(app.tree.layout.windowBodyViewport(app.root.id).width).toBeCloseTo(160, 2);
    expect(app.tree.layout.windowBodyViewport(app.root.id).height).toBeCloseTo(100, 2);
    expect(app.tree.layout.get(app.root.id).rect.width).toBeCloseTo(74, 2);
    let hostPointerDowns = 0;
    app.root.onPointer((event) => {
      if (event.phase === "down") hostPointerDowns++;
    });
    app.root.flush();
    const hostHit = app.root.measureLayout();
    const hostPoint = { x: hostHit.right - 2, y: hostHit.top + 2 };
    app.renderer.pointer(app.tree, { type: "down", ...hostPoint });
    app.renderer.pointer(app.tree, { type: "up", ...hostPoint });
    expect(hostPointerDowns).toBe(1);
    const repeated = app.root.frame();
    app.root.setBodySize(160, 100).flush();
    expect(app.root.frame()).toEqual(repeated);
    const hostLayout = app.root.measureLayout();
    const hostVisual = app.root.measure();
    app.root.translate(40, 30).flush();
    expect(app.root.measureLayout()).toEqual(hostLayout);
    expect(app.root.measure()).toEqual(hostVisual);
    frameOf(app.root).translate(7, 9).flush();
    expect(app.root.measure()).toMatchObject({
      left: hostVisual.left + 7,
      top: hostVisual.top + 9,
      width: hostVisual.width,
      height: hostVisual.height,
    });
    frameOf(app.root).translate(0, 0);
    app.root.translate(0, 0).flush();
    app.root.setGeometry({ width: 190, height: 160 }).flush();
    // A program's own geometry no longer reports a settle, whose handlers
    // used to lay the tree out as a side effect: lay it out to read it.
    app.tree.flush();
    expect(app.tree.layout.windowBodyViewport(app.root.id)).toMatchObject({
      width: 190,
      height: 140,
    });
    expect(app.tree.scene.get(app.root.id).state.layout).toEqual(authoredBodyLayout);
    app.root.setBodySize(1, 1).flush();
    expect(app.tree.layout.windowBodyViewport(app.root.id).width).toBeCloseTo(1, 2);
    expect(app.tree.layout.windowBodyViewport(app.root.id).height).toBeCloseTo(1, 2);
    expect(app.tree.scene.get(app.root.id).state.layout).toEqual(authoredBodyLayout);
    expect(app.root.frame().width).toBeCloseTo(3, 1);
    expect(app.root.frame().height).toBeCloseTo(22, 1);
    frameOf(app.root).maxW(100).flush();
    const constrainedFrame = app.root.frame();
    const constrainedRootLayout = app.tree.scene.get(windowSystem(app.root).frameId()).state.layout;
    const constrainedBodyLayout = app.tree.scene.get(app.root.id).state.layout;
    expect(() => app.root.setBodySize(300, 100)).toThrow("cannot be realized");
    expect(app.root.frame()).toEqual(constrainedFrame);
    expect(app.tree.scene.get(windowSystem(app.root).frameId()).state.layout).toEqual(
      constrainedRootLayout,
    );
    expect(app.tree.scene.get(app.root.id).state.layout).toEqual(constrainedBodyLayout);
    windowSystem(app.root).toggleCollapse();
    const constrainedCollapsed = app.root.frame();
    expect(() => app.root.setBodySize(300, 100)).toThrow("cannot be realized");
    expect(app.root.frame()).toEqual(constrainedCollapsed);
    expect(windowSystem(app.root).frameState().collapsed).toBe(true);
    expect(app.tree.scene.get(windowSystem(app.root).frameId()).state.layout).toEqual(
      constrainedRootLayout,
    );
    expect(app.tree.scene.get(app.root.id).state.layout).toEqual(constrainedBodyLayout);
    windowSystem(app.root).toggleCollapse();
  } finally {
    app.dispose();
  }
});

test("Skia body sizing requires one current direct body and rejects retired lifetimes atomically", () => {
  const app = calculator();
  const mounts: Array<{ dispose(): void }> = [];
  try {
    const missing = new Window({ frame: { name: "missing-body", width: 120, height: 80 } });
    mounts.push(missing.mount(app.renderer, app.target));
    frameOf(missing).remove(missing);
    missing.flush();
    const missingFrame = missing.frame();
    expect(() => missing.setBodySize(40, 30)).toThrow("one attached body");
    expect(missing.frame()).toEqual(missingFrame);

    const ambiguous = new Window({ frame: { name: "ambiguous-body", width: 120, height: 80 } });
    frameOf(ambiguous).append(new WindowBody());
    mounts.push(ambiguous.mount(app.renderer, app.target));
    const ambiguousFrame = ambiguous.frame();
    expect(() => ambiguous.setBodySize(40, 30)).toThrow("one attached body");
    expect(ambiguous.frame()).toEqual(ambiguousFrame);

    const replaced = new Window({ frame: { name: "replacement-body", width: 120, height: 80 } });
    const original = replaced;
    mounts.push(replaced.mount(app.renderer, app.target));
    const replacement = new WindowBody().hidden();
    frameOf(replaced).remove(original);
    frameOf(replaced).append(replacement).flush();
    replaced.setBodySize(40, 30).flush();
    expect(replacement.measureLayout()).toMatchObject({ width: 40, height: 30 });
    expect(() => original.measureLayout()).toThrow("not mounted");

    const retired = new Window({ frame: { name: "retired-body", width: 120, height: 80 } });
    const retiredMount = retired.mount(app.renderer, app.target);
    const retiredTree = app.renderer.tree(windowSystem(retired).frameId());
    retiredMount.dispose();
    expect(() =>
      app.renderer.command(retiredTree, {
        type: "set-body-size",
        id: retired.id,
        width: 40,
        height: 30,
      }),
    ).toThrow("unmounted");
  } finally {
    for (const mount of mounts.reverse()) mount.dispose();
    app.dispose();
  }
});

test("real calculator uses Skia pointer hit testing and its window keymap", () => {
  const app = calculator();
  try {
    const before = app.tree.rect(windowSystem(app.root).frameId());
    // Browser reference: 202 × 290.296875 logical pixels with the same font.
    expect(before.width).toBe(202);
    expect(Math.abs(before.height - 290.296875)).toBeLessThan(1);
    const zero = app.tree.rect(app.button("0"));
    const one = app.tree.rect(app.button("1"));
    const two = app.tree.rect(app.button("2"));
    expect(zero.width).toBe(one.width + two.width + two.left - one.right);
    for (const key of ["1", "+", "2", "="]) app.click(key);
    expect(app.engine.display.get()).toBe("3");
    app.click("C");
    for (const key of ["7", "*", "8", "Enter"]) {
      expect(app.renderer.key(app.tree, key)).toBe(true);
      app.root.flush();
    }
    expect(app.engine.display.get()).toBe("56");
    expect(app.tree.rect(windowSystem(app.root).frameId())).toEqual(before);
    app.renderer.draw(app.tree);
    // 8 for the frame — the window, its titlebar, close, minimize, the title,
    // its label, the palette chevron, collapse — then the body, the display,
    // the keypad and its 19 keys: 8 + 3 + 19 = 30.
    expect(app.tree.scene.size).toBe(30);
  } finally {
    app.dispose();
  }
  expect(app.tree.stopped).toBe(true);
  expect(() => app.renderer.tree(windowSystem(app.root).frameId())).toThrow("No Skia tree");
});

test("pointer release outside and cancellation do not activate calculator keys", () => {
  const app = calculator();
  try {
    const rect = app.tree.rect(app.button("7"));
    const point = { x: rect.left + 2, y: rect.top + 2 };
    app.renderer.pointer(app.tree, { type: "down", ...point });
    app.renderer.pointer(app.tree, { type: "up", x: 300, y: 400 });
    app.root.flush();
    expect(app.engine.display.get()).toBe("0");
    app.renderer.pointer(app.tree, { type: "down", ...point });
    app.renderer.pointer(app.tree, { type: "cancel", ...point });
    app.root.flush();
    expect(app.engine.display.get()).toBe("0");
    app.renderer.key(app.tree, "Tab");
    expect(app.tree.focusVisible).toBe(true);
  } finally {
    app.dispose();
  }
});

test("collapsed or detached calculator content cannot retain focus or activate", () => {
  const app = calculator();
  try {
    const id = app.button("7");
    app.click("7");
    expect(app.tree.focus).toBe(id);
    expect(app.tree.focusVisible).toBe(false);
    windowSystem(app.root).toggleCollapse();
    expect(app.tree.focus).toBeNull();
    expect(app.renderer.key(app.tree, "Tab")).toBe(false);
    app.node(id).activate();
    app.root.flush();
    expect(app.engine.display.get()).toBe("7");
    windowSystem(app.root).toggleCollapse();
    app.click("7");
    expect(app.engine.display.get()).toBe("77");
    const detached = app.node(id);
    requiredFixtureValue(
      detached.parent,
      "collapsed or detached calculator content cannot retain focus or activate requires detached.parent",
    ).remove(detached);
    app.root.flush();
    expect(app.tree.focus).toBeNull();
    expect(() => detached.activate()).toThrow("not mounted");
    expect(app.engine.display.get()).toBe("77");
  } finally {
    app.dispose();
  }
});

test("an inert ancestor cancels a press and is not a hit target", () => {
  const app = calculator();
  try {
    const id = app.button("7");
    const button = app.node(id);
    const parent = requiredFixtureValue(
      button.parent,
      "an inert ancestor cancels a press and is not a hit target requires button.parent",
    );
    const rect = app.tree.rect(id);
    const point = { x: rect.left + 2, y: rect.top + 2 };
    app.renderer.pointer(app.tree, { type: "down", ...point });
    expect(app.tree.focus).toBe(id);
    if (!(parent instanceof Widget))
      throw new Error("calculator button parent must support inert state");
    parent.inert(true);
    app.root.flush();
    expect(app.tree.focus).toBeNull();
    expect(app.tree.pressed).toBeNull();
    expect(app.tree.pointerId).toBeNull();
    app.renderer.pointer(app.tree, { type: "up", ...point });
    button.focus();
    button.activate();
    app.root.flush();
    expect(app.tree.focus).toBeNull();
    expect(app.engine.display.get()).toBe("0");

    parent.inert(false);
    app.root.flush();
    const overlay = new Box().absolute().left(0).top(0).w(400).h(500).inert();
    app.root.append(overlay);
    app.root.flush();
    app.click("7");
    expect(app.engine.display.get()).toBe("7");
    overlay.inert(false);
    app.root.flush();
    app.click("8");
    expect(app.engine.display.get()).toBe("7");
  } finally {
    app.dispose();
  }
});

test("disabling a pressed ancestor cancels activation and focus", () => {
  const app = calculator();
  try {
    const id = app.button("7");
    const button = app.node(id);
    const parent = requiredFixtureValue(
      button.parent,
      "disabling a pressed ancestor cancels activation and focus requires button.parent",
    );
    const rect = app.tree.rect(id);
    const point = { x: rect.left + 2, y: rect.top + 2 };
    app.renderer.pointer(app.tree, { type: "down", ...point });
    expect(app.tree.focus).toBe(id);
    parent.control({ enabled: false });
    app.root.flush();
    expect(app.tree.focus).toBeNull();
    expect(app.tree.pressed).toBeNull();
    expect(app.tree.pointerId).toBeNull();
    app.renderer.pointer(app.tree, { type: "up", ...point });
    button.focus();
    button.activate();
    app.root.flush();
    expect(app.tree.focus).toBeNull();
    expect(app.engine.display.get()).toBe("0");
  } finally {
    app.dispose();
  }
});

test("same-parent Button reinsertion retires Skia focus before a coalesced flush", () => {
  const app = calculator();
  try {
    app.click("7");
    const button = app.node(app.button("7"));
    const parent = requiredFixtureValue(
      button.parent,
      "same-parent Button reinsertion retires Skia focus before a coalesced flush requires button.parent",
    );
    expect(app.tree.focus).toBe(button.id);
    parent.remove(button);
    parent.append(button);
    expect(app.tree.focus).toBeNull();
    expect(app.tree.focusVisible).toBe(false);
    app.root.flush();
    expect(app.tree.focus).toBeNull();
    expect(app.renderer.key(app.tree, "5")).toBe(true);
    app.root.flush();
    expect(app.engine.display.get()).toBe("75");
  } finally {
    app.dispose();
  }
});

test("frame placement moves input bounds and collapse preserves authored geometry", async () => {
  const app = calculator();
  try {
    const original = app.root.frame();
    const key = app.tree.rect(app.button("7"));
    const settled: unknown[] = [];
    const stop = windowSystem(app.root).onFrameEvent((event) => {
      if (event.type === "geometry-settled") settled.push(event.frame);
    });
    const authoredLeft = { unit: "percent" as const, value: 10 };
    app.root.setGeometry({
      left: authoredLeft,
      top: 24,
      width: { unit: "percent", value: 50 },
      height: 320,
    });
    authoredLeft.value = 90;
    expect(windowSystem(app.root).authoredGeometry()).toEqual({
      left: { unit: "percent", value: 10 },
      top: 24,
      width: { unit: "percent", value: 50 },
      height: 320,
      zIndex: null,
    });
    expect(app.root.frame()).toMatchObject({ left: 32, top: 24, width: 160, height: 320 });
    const metrics = app.tree.target.environment.metrics as { containingWidth: number };
    metrics.containingWidth = 400;
    expect(app.root.frame()).toMatchObject({ left: 40, top: 24, width: 200, height: 320 });
    expect(app.tree.rect(app.button("7")).left - key.left).toBe(40 - original.left);
    const expanded = app.root.frame();
    windowSystem(app.root).toggleCollapse();
    expect(app.root.frame().width).toBe(expanded.width);
    expect(app.root.frame().height).toBeLessThan(expanded.height);
    expect(windowSystem(app.root).authoredGeometry().height).toBe(320);
    windowSystem(app.root).toggleCollapse();
    expect(app.root.frame()).toEqual(expanded);
    await app.root.moveTo(48, 50);
    expect(app.root.frame()).toMatchObject({ left: 48, top: 50 });
    // Only the move settles: a program's setGeometry is not the user settling
    // the frame (the DOM frame's contract).
    expect(settled).toHaveLength(1);
    app.root.setGeometry({ width: 210 });
    expect(app.root.frame()).toMatchObject({ left: 48, top: 50, width: 210 });
    app.root.setGeometry({ left: undefined, top: undefined });
    expect(app.root.frame()).toMatchObject({ left: 16, top: 16, width: 210 });
    expect(windowSystem(app.root).authoredGeometry()).toMatchObject({
      left: null,
      top: null,
      width: 210,
    });
    app.root.setGeometry({ left: -12, top: -8 });
    expect(app.root.frame()).toMatchObject({ left: -12, top: -8, width: 210 });
    expect(() => app.root.setGeometry({ left: 99, width: "unsupported" } as never)).toThrow(
      "Unsupported frame width length",
    );
    expect(app.root.frame()).toMatchObject({ left: -12, width: 210 });
    app.root.setGeometry({ width: null, height: null });
    expect(app.root.frame()).toMatchObject({ width: original.width, height: original.height });
    app.click("7");
    expect(app.engine.display.get()).toBe("7");
    stop();
  } finally {
    app.dispose();
  }
});

test("projected Skia collapse refreshes authored geometry and replaced body identity", () => {
  const app = calculator();
  const original = frameOf(app.root).snapshot();
  try {
    const accepted = app.tree.frameProjectionAcceptedRevision;
    const state = {
      visible: true,
      minimized: false,
      active: true,
      closed: false,
      collapsed: true,
      maximized: false,
      attention: false,
      notResponding: false,
      offDesktop: false,
      taskButtonHidden: false,
      pinned: false,
      unsaved: false,
    } as const;
    const collapse = app.renderer.prepareWindowFrameProjection(app.tree, {
      id: windowSystem(app.root).frameId(),
      revision: accepted + 1,
      expectedAcceptedRevision: accepted,
      state,
    });
    collapse.commit();
    collapse.publish();
    const collapsedHeight = app.tree.rect(windowSystem(app.root).frameId()).height;

    const replacement = new WindowBody().hidden().child(new Text("replacement"));
    const children = original.children.map((child) =>
      child.id === app.root.id ? replacement.snapshot() : child,
    );
    app.renderer.apply(app.tree, [
      {
        type: "layout",
        id: windowSystem(app.root).frameId(),
        changes: {
          width: { unit: "px", value: 240 },
          height: { unit: "px", value: 330 },
        },
      },
      { type: "children", id: windowSystem(app.root).frameId(), children },
    ]);
    expect(app.tree.rect(windowSystem(app.root).frameId())).toMatchObject({
      width: 240,
      height: collapsedHeight,
    });
    expect(app.tree.layout.get(replacement.id).layout.hidden).toBe(true);
    expect(app.tree.scene.get(replacement.id).state.layout.hidden).toBe(true);
    expect(app.tree.scene.get(app.root.id).parent).toBeNull();
    expect(() => app.tree.layout.get(app.root.id)).toThrow("not laid out");

    const expand = app.renderer.prepareWindowFrameProjection(app.tree, {
      id: windowSystem(app.root).frameId(),
      revision: accepted + 2,
      expectedAcceptedRevision: accepted + 1,
      state: { ...state, collapsed: false },
    });
    expand.commit();
    expand.publish();
    expect(app.tree.rect(windowSystem(app.root).frameId())).toMatchObject({
      width: 240,
      height: 330,
    });
    expect(app.tree.layout.get(replacement.id).layout.hidden).toBe(true);
    expect(app.tree.scene.get(replacement.id).state.layout.hidden).toBe(true);

    app.renderer.apply(app.tree, [
      {
        type: "children",
        id: windowSystem(app.root).frameId(),
        children: children.filter((child) => child.id !== replacement.id),
      },
    ]);
    expect(() =>
      app.renderer.prepareWindowFrameProjection(app.tree, {
        id: windowSystem(app.root).frameId(),
        revision: accepted + 3,
        expectedAcceptedRevision: accepted + 2,
        state: { ...state, collapsed: false },
      }),
    ).toThrow("direct attached window body");
  } finally {
    app.renderer.apply(app.tree, [
      {
        type: "layout",
        id: windowSystem(app.root).frameId(),
        changes: { width: original.state.layout.width, height: original.state.layout.height },
      },
      { type: "children", id: windowSystem(app.root).frameId(), children: original.children },
    ]);
    app.dispose();
  }
});

test("Skia frame projections roll back and superseded publication is inert", () => {
  const app = calculator();
  try {
    const accepted = app.tree.frameProjectionAcceptedRevision;
    const base = {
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
    } as const;
    const older = app.renderer.prepareWindowFrameProjection(app.tree, {
      id: windowSystem(app.root).frameId(),
      revision: accepted + 1,
      expectedAcceptedRevision: accepted,
      state: { ...base, collapsed: true },
    });
    older.commit();
    const newer = app.renderer.prepareWindowFrameProjection(app.tree, {
      id: windowSystem(app.root).frameId(),
      revision: accepted + 2,
      expectedAcceptedRevision: accepted + 1,
      state: base,
    });
    newer.commit();
    const beforePublish = app.invalidations();
    older.publish();
    expect(app.invalidations()).toBe(beforePublish);
    expect(app.tree.collapsed).toBe(false);
    newer.publish();
    expect(app.invalidations()).toBe(beforePublish + 1);

    const frame = app.tree.rect(windowSystem(app.root).frameId());
    const rollback = app.renderer.prepareWindowFrameProjection(app.tree, {
      id: windowSystem(app.root).frameId(),
      revision: accepted + 3,
      expectedAcceptedRevision: accepted + 2,
      state: { ...base, visible: false, minimized: true },
    });
    rollback.commit();
    expect(app.tree.visible).toBe(false);
    rollback.rollback();
    expect(app.tree.visible).toBe(true);
    expect(app.tree.rect(windowSystem(app.root).frameId())).toEqual(frame);
    expect(() =>
      app.renderer.prepareWindowFrameProjection(app.tree, {
        id: windowSystem(app.root).frameId(),
        revision: accepted + 3,
        expectedAcceptedRevision: accepted + 2,
        state: base,
      }),
    ).toThrow("revision must advance");
    expect(() =>
      app.renderer.prepareWindowFrameProjection(app.tree, {
        id: app.root.id,
        revision: accepted + 4,
        expectedAcceptedRevision: accepted + 2,
        state: base,
      }),
    ).toThrow("application-window root");
  } finally {
    app.dispose();
  }
});

test("repeated independent calculator mounts release retained nodes and fonts", async () => {
  const baseline = YogaLayoutBox.liveCount;
  for (let iteration = 0; iteration < 5; iteration++) {
    const first = calculator(),
      second = calculator();
    try {
      first.click("7");
      second.click("2");
      expect(first.engine.display.get()).toBe("7");
      expect(second.engine.display.get()).toBe("2");
      first.renderer.draw(first.tree);
      second.renderer.draw(second.tree);
      expect(YogaLayoutBox.liveCount).toBeGreaterThan(baseline);
      expect(first.text.resourceCount).toBeGreaterThan(0);
    } finally {
      first.dispose();
      second.dispose();
    }
    expect(YogaLayoutBox.liveCount).toBe(baseline);
    for (const app of [first, second]) {
      expect(app.tree.scene.size).toBe(0);
      expect(app.tree.layout.size).toBe(0);
      expect(app.text.resourceCount).toBe(0);
      expect(app.tree.pointerId).toBeNull();
      expect(() => app.renderer.draw(app.tree)).toThrow("unmounted");
      expect(() => app.renderer.key(app.tree, "7")).toThrow("unmounted");
      // A late application signal must not enqueue rendering after owner teardown.
      app.engine.display.set("late");
    }
    await Promise.resolve();
    expect(YogaLayoutBox.liveCount).toBe(baseline);
  }
});

test("explicit synchronous layout uses its engine and never starts browser layout workers", async () => {
  let created = 0;
  let workers = 0;
  const values = new Map<string, string>([["yore.skia.layoutThread", "always"]]);
  const storage = {
    get: (key: string) => values.get(key) ?? null,
    set: (key: string, value: string) => {
      values.set(key, value);
    },
    delete: (key: string) => {
      values.delete(key);
    },
    clear: () => {
      values.clear();
    },
    entries: (prefix = "") => [...values.entries()].filter(([key]) => key.startsWith(prefix)),
  };
  const unbindStorage = bindStorageHost({
    local: storage,
    session: storage,
    onLocalChange: () => () => {},
  });
  const unbindWorker = layoutWorkerService.bind(() => {
    workers++;
    throw new Error("Synchronous layout must not create a worker");
  });
  const renderer = new CoreSkiaWidgetRenderer({
    engine: {
      values: wasmYogaEngine.values,
      create() {
        created++;
        return wasmYogaEngine.create();
      },
    },
    threaded: false,
  });
  let app: ReturnType<typeof calculator> | undefined;
  try {
    app = calculator(renderer);
    for (const key of ["2", "+", "3", "="]) app.click(key);
    expect(app.engine.display.get()).toBe("5");
    app.renderer.draw(app.tree);
    expect(created).toBeGreaterThan(0);
    expect(app.tree.layout).toBeInstanceOf(EngineSceneLayout);
    expect(workers).toBe(0);
  } finally {
    app?.dispose();
    await unbindWorker();
    unbindStorage();
  }
});
