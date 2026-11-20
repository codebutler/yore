import { wasmYogaEngine } from "./yoga-wasm-engine.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";
import { CORE_FONT_ASSETS } from "../font-assets.ts";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { sliderFixture, verticalSliderFixture } from "../../gui/internal/fixtures/slider.ts";
import { mountView } from "../../gui/view.ts";
import { Slider } from "../../gui/internal/widgets/slider.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaTree, SkiaWidgetRenderer } from "./skia-renderer.ts";
import type { Rect, WidgetHostInputSink } from "./types.ts";
import { SLIDER_DEFAULTS, sliderGeometry } from "./slider-defaults.ts";
import {
  sliderLabelRowHeight,
  sliderMarkBox,
  sliderMarkGeometry,
  sliderTrackBand,
} from "./slider-scale.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { Color } from "../../std/color.ts";
import { themePalette } from "../theme-palette.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("slider keyboard changes are stepped, bounded and ordered after widget key handlers", () => {
  const host = fixture();
  const slider = host.sliders[1];
  const events: string[] = [];
  slider.onInput((value) =>
    events.push(`input:${String(value)}:${String(slider.state.semantics.valueNow)}`),
  );
  slider.onChangeEvent((event) => {
    events.push(`change:${event.value}`);
  });
  try {
    slider.focus();
    for (const key of [
      "ArrowRight",
      "ArrowDown",
      "PageUp",
      "Home",
      "ArrowLeft",
      "End",
      "ArrowRight",
    ])
      expect(host.renderer.key(host.tree, key)).toBe(true);
    expect(events).toEqual([
      "input:51:51",
      "change:51",
      "input:50:50",
      "change:50",
      "input:60:60",
      "change:60",
      "input:0:0",
      "change:0",
      "input:100:100",
      "change:100",
    ]);
    slider.onKeyEvent(() => ({ type: "prevent-default" }));
    host.renderer.key(host.tree, "Home");
    expect(slider.state.control.value).toBe("100");
    slider.control({ enabled: false }).flush();
    host.renderer.key(host.tree, "ArrowLeft");
    expect(slider.state.control.value).toBe("100");
    host.renderer.key(host.tree, "Tab");
    expect(host.tree.focus).toBe(host.sliders[0].id);
    host.renderer.key(host.tree, "Tab");
    expect(host.tree.focus).toBe(host.sliders[2].id);
  } finally {
    host.dispose();
  }
});

test("a held slider key moves live and settles once: on release, or when the focus leaves", () => {
  const host = fixture();
  const slider = host.sliders[0];
  const changes: string[] = [];
  slider.onChangeEvent((event) => {
    changes.push(event.value);
  });
  const press = (kind: "down" | "up", repeat: boolean) =>
    host.renderer.keySample(host.tree, {
      kind,
      key: "ArrowRight",
      code: "ArrowRight",
      repeat,
      composing: false,
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
  try {
    slider.focus();
    press("down", false);
    for (let i = 0; i < 4; i++) press("down", true);
    expect(changes).toEqual(["1"]);
    expect(slider.state.control.value).toBe("5");
    press("up", false);
    expect(changes).toEqual(["1", "5"]);
    // A second hold cut off by the focus moving away settles at once.
    press("down", false);
    press("down", true);
    press("down", true);
    host.sliders[2].focus();
    expect(changes).toEqual(["1", "5", "6", "8"]);
    press("up", false);
    expect(changes).toEqual(["1", "5", "6", "8"]);
  } finally {
    host.dispose();
  }
});

test("slider disposal from input prevents a trailing change callback", () => {
  const host = fixture();
  let changes = 0;
  host.sliders[0].onInput(() => {
    host.root.dispose();
  });
  host.sliders[0].onChangeEvent(() => {
    changes++;
  });
  try {
    host.sliders[0].focus();
    expect(() => host.renderer.key(host.tree, "ArrowRight")).not.toThrow();
    expect(changes).toBe(0);
  } finally {
    host.dispose();
  }
});

test("a throwing Slider key callback retires its operation and fresh input recovers", () => {
  const host = fixture();
  const slider = host.sliders[0];
  let throwOnce = true;
  slider.onKeyEvent(() => {
    if (throwOnce) {
      throwOnce = false;
      throw new Error("scripted Slider key callback failure");
    }
  });
  try {
    slider.focus();
    expect(() => host.renderer.key(host.tree, "ArrowRight")).toThrow(
      "scripted Slider key callback failure",
    );
    expect(host.renderer.key(host.tree, "ArrowRight")).toBe(true);
    expect(slider.state.control.value).toBe("1");
    expect(
      host.renderer.keySample(host.tree, {
        kind: "up",
        key: "ArrowRight",
        code: "ArrowRight",
        repeat: false,
        composing: false,
        modifiers: { shift: false, ctrl: false, alt: false, meta: false },
      }),
    ).toBe(true);
  } finally {
    host.dispose();
  }
});

test("slider keyboard stepping retains decimal endpoints and clamps arithmetic overflow", () => {
  const host = fixture();
  const slider = host.sliders[0];
  try {
    slider.control({ min: 0.1, max: 0.3, step: 0.1, value: "0.1" }).flush();
    slider.focus();
    host.renderer.key(host.tree, "ArrowRight");
    expect(slider.state.control.value).toBe("0.2");
    host.renderer.key(host.tree, "ArrowRight");
    expect(slider.state.control.value).toBe("0.3");
    host.renderer.key(host.tree, "ArrowRight");
    expect(slider.state.control.value).toBe("0.3");
    slider.control({ min: 0, max: 1.7e308, step: 1e308, value: "1e308" }).flush();
    host.renderer.key(host.tree, "ArrowRight");
    expect(slider.state.control.value).toBe("1e+308");
  } finally {
    host.dispose();
  }
});

test("shared key callbacks preserve reentrant authored range through change and ARIA", () => {
  const host = fixture();
  const slider = host.sliders[1];
  const observations: string[] = [];
  slider.onKeyEvent(() => {
    observations.push("key");
  });
  slider.onInput(() => {
    observations.push("input");
    slider.control({ min: 10, max: 20, step: 2, value: "12" }).flush();
  });
  slider.onChangeEvent(() => {
    observations.push(
      `change:${String(slider.state.control.value)}:${String(slider.state.semantics.valueNow)}`,
    );
  });
  try {
    slider.focus();
    expect(host.renderer.key(host.tree, "ArrowRight")).toBe(true);
    expect(observations).toEqual(["key", "input", "change:12:12"]);
    expect(host.tree.scene.get(slider.id).state).toMatchObject({
      control: { value: "12", min: 10, max: 20, step: 2 },
      semantics: { valueNow: 12, valueMin: 10, valueMax: 20 },
    });
  } finally {
    host.dispose();
  }
});

test("focused Slider keeps plain keys from the selected window shortcut binding", () => {
  const surface = requireFixture(
    kit.MakeSurface(160, 104),
    "skia-slider.test.ts:165: expected kit.MakeSurface(160, 104)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: { name: "slider-keys", noTitlebar: true, noResize: true, width: 160, height: 104 },
  });
  const slider = new Slider(50);
  root.child(slider);
  let shortcuts = 0;
  root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 160,
        viewportHeight: 104,
        containingWidth: 160,
        containingHeight: 104,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const view = mountView(root, (cx) => {
    cx.action("plain-x", () => shortcuts++);
    cx.bindKeys({ x: "plain-x" });
    return { root };
  });
  try {
    windowSystem(root).selectInputLead(true);
    windowSystem(root).reveal(false);
    slider.focus();
    renderer.key(renderer.tree(windowSystem(root).frameId()), "x");
    expect(shortcuts).toBe(0);
    slider.blur();
    expect(renderer.key(renderer.tree(windowSystem(root).frameId()), "x")).toBe(true);
    expect(shortcuts).toBe(1);
  } finally {
    view.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("focused Slider keeps plain keys local while modified window accelerators still run", () => {
  const surface = requireFixture(
    kit.MakeSurface(160, 104),
    "skia-slider.test.ts:215: expected kit.MakeSurface(160, 104)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  const root = new Window({
    frame: {
      name: "slider-modified-keys",
      noTitlebar: true,
      noResize: true,
      width: 160,
      height: 104,
    },
  });
  const slider = new Slider(50);
  root.child(slider);
  const invoked: string[] = [];
  root.mount(renderer, {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 160,
        viewportHeight: 104,
        containingWidth: 160,
        containingHeight: 104,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  });
  const view = mountView(root, (cx) => {
    cx.action("plain-x", () => invoked.push("plain"));
    cx.action("modified-x", () => invoked.push("modified"));
    cx.bindKeys({ x: "plain-x", "mod+x": "modified-x" });
    return { root };
  });
  try {
    windowSystem(root).selectInputLead(true);
    windowSystem(root).reveal(false);
    slider.focus();
    renderer.key(renderer.tree(windowSystem(root).frameId()), "x");
    renderer.key(renderer.tree(windowSystem(root).frameId()), "x", {
      shift: false,
      ctrl: true,
      alt: false,
      meta: false,
    });
    expect(invoked).toEqual(["modified"]);
  } finally {
    view.dispose();
    text.dispose();
    surface.dispose();
  }
});

function fixture(
  build: () => { root: Box; sliders: Slider[] } = sliderFixture,
  width = 160,
  height = 104,
  fonts: ConstructorParameters<typeof SkiaText>[1] = {},
) {
  const { root, sliders } = build();
  const surface = requireFixture(
    kit.MakeSurface(width, height),
    "skia-slider.test.ts:276: expected kit.MakeSurface(width, height)",
  );
  const text = new SkiaText(kit, fonts);
  const renderer = new SkiaWidgetRenderer();
  let invalidations = 0;
  const mounted = root.mount(renderer, {
    kit,
    surface,
    text,
    invalidate: () => invalidations++,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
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
  });
  return {
    root,
    sliders,
    surface,
    text,
    renderer,
    mounted,
    tree: renderer.tree(root.id),
    invalidations: () => invalidations,
    dispose() {
      mounted.dispose();
      text.dispose();
      surface.dispose();
    },
  };
}

function mechanicalFixture() {
  const { root, sliders } = sliderFixture();
  const surface = requireFixture(
    kit.MakeSurface(160, 104),
    "skia-slider.test.ts:319: expected kit.MakeSurface(160, 104)",
  );
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  let invalidations = 0;
  const unexpectedInput = (): never => {
    throw new Error("Mechanical Slider fixture received unexpected input");
  };
  const inputs: WidgetHostInputSink = {
    groupNamespace: "skia-slider-mechanical",
    event: unexpectedInput,
    cancelPointerGestures: unexpectedInput,
    observeFocus: unexpectedInput,
    resolveFocus: unexpectedInput,
    key: unexpectedInput,
    wheel: () => false,
    observePointerPress: () => {},
    pointerDown: () => ({ type: "ignored" }),
    heldKeyOperations: () => [],
    button: unexpectedInput,
    beginButtonOperation: unexpectedInput,
    beginCheckOperation: unexpectedInput,
    check: unexpectedInput,
    beginSliderOperation: unexpectedInput,
    slider: unexpectedInput,
  };
  const target = {
    kit,
    surface,
    text,
    invalidate: () => invalidations++,
    scale: 1,
    palette: themePalette("light"),
    environment: {
      typography: { family: "ui", size: 14 },
      metrics: {
        viewportWidth: 160,
        viewportHeight: 104,
        containingWidth: 160,
        containingHeight: 104,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, top: 0, right: 0, bottom: 0 },
      },
    },
  };
  const tree = new SkiaTree(
    { engine: wasmYogaEngine, threaded: true },
    root.snapshot(),
    target,
    () => ({ type: "ignored" }),
    inputs,
  );
  for (const slider of sliders) {
    const state = slider.state.control;
    const initial = renderer.prepareSliderProjection(tree, 1, {
      id: slider.id,
      value: requireFixture(state.value, "skia-slider.test.ts:369: expected state.value"),
      min: requireFixture(state.min, "skia-slider.test.ts:370: expected state.min"),
      max: requireFixture(state.max, "skia-slider.test.ts:371: expected state.max"),
      step: requireFixture(state.step, "skia-slider.test.ts:372: expected state.step"),
    });
    initial.commit();
    initial.publish();
  }
  invalidations = 0;
  return {
    root,
    sliders,
    surface,
    text,
    renderer,
    tree,
    invalidations: () => invalidations,
    dispose() {
      renderer.unmount(tree);
      text.dispose();
      surface.dispose();
    },
  };
}

test("prepared Slider projection commits, rolls back, and publishes mechanically", () => {
  const host = mechanicalFixture();
  try {
    const slider = host.sliders[1];
    const prepared = host.renderer.prepareSliderProjection(host.tree, 2, {
      id: slider.id,
      value: "75",
      min: 0,
      max: 100,
      step: 5,
    });
    expect(host.tree.scene.get(slider.id).state.control.value).toBe("50");
    prepared.commit();
    expect(host.invalidations()).toBe(0);
    expect(host.tree.scene.get(slider.id).state).toMatchObject({
      control: { value: "75", min: 0, max: 100, step: 5 },
      semantics: { valueNow: 75, valueMin: 0, valueMax: 100 },
    });
    prepared.rollback();
    prepared.rollback();
    expect(host.tree.scene.get(slider.id).state).toMatchObject({
      control: { value: "50", min: 0, max: 100, step: 1 },
      semantics: { valueNow: 50, valueMin: 0, valueMax: 100 },
    });
    const accepted = host.renderer.prepareSliderProjection(host.tree, 3, {
      id: slider.id,
      value: "80",
      min: 0,
      max: 100,
      step: 5,
    });
    accepted.commit();
    accepted.publish();
    expect(host.invalidations()).toBe(1);
    expect(() => {
      accepted.rollback();
    }).toThrow("cannot roll back");
  } finally {
    host.dispose();
  }
});

test("Slider projection revisions are independent per control and reject superseded ABA", () => {
  const host = mechanicalFixture();
  try {
    const [first, second] = host.sliders;
    const older = host.renderer.prepareSliderProjection(host.tree, 2, {
      id: first.id,
      value: "25",
      min: 0,
      max: 100,
      step: 1,
    });
    const independent = host.renderer.prepareSliderProjection(host.tree, 2, {
      id: second.id,
      value: "75",
      min: 0,
      max: 100,
      step: 1,
    });
    const newer = host.renderer.prepareSliderProjection(host.tree, 3, {
      id: first.id,
      value: "30",
      min: 0,
      max: 100,
      step: 1,
    });
    expect(() => {
      older.commit();
    }).toThrow("superseded");
    independent.commit();
    newer.commit();
    newer.rollback();
    independent.rollback();
    expect(() => {
      older.rollback();
    }).toThrow("superseded");
    expect(host.tree.scene.get(first.id).state.control.value).toBe("0");
    expect(host.tree.scene.get(second.id).state.control.value).toBe("50");
  } finally {
    host.dispose();
  }
});

test("Slider projection restores partial scene writes and retires its per-id ledger", () => {
  const host = mechanicalFixture();
  const slider = host.sliders[0];
  try {
    const prepared = host.renderer.prepareSliderProjection(host.tree, 2, {
      id: slider.id,
      value: "40",
      min: 0,
      max: 100,
      step: 10,
    });
    const apply = host.tree.scene.apply.bind(host.tree.scene);
    host.tree.scene.apply = (patches) => {
      apply(patches.slice(0, 1));
      throw new Error("scripted Slider projection failure");
    };
    expect(() => {
      prepared.commit();
    }).toThrow("scripted Slider projection failure");
    host.tree.scene.apply = apply;
    prepared.rollback();
    expect(host.tree.scene.get(slider.id).state).toMatchObject({
      control: { value: "0", min: 0, max: 100, step: 1 },
      semantics: { valueNow: 0, valueMin: 0, valueMax: 100 },
    });
    const detached = host.renderer.prepareSliderProjection(host.tree, 3, {
      id: slider.id,
      value: "50",
      min: 0,
      max: 100,
      step: 10,
    });
    host.root.remove(slider);
    const retirement = host.renderer.prepareSliderPatchStaging(host.tree, [
      {
        type: "children",
        id: host.root.id,
        children: host.sliders.slice(1).map((child) => child.snapshot()),
      },
    ]);
    host.tree.scene.apply(retirement.patches);
    retirement.complete();
    expect(host.tree.sliderProjections.has(slider.id)).toBe(false);
    expect(() => {
      detached.commit();
    }).toThrow("superseded");
  } finally {
    host.dispose();
  }
});

test("prepared Slider patch staging preserves accepted range and ARIA through stale patches", () => {
  const host = mechanicalFixture();
  try {
    const first = host.sliders[0];
    const stale = first.snapshot();
    const staging = host.renderer.prepareSliderPatchStaging(host.tree, [
      {
        type: "children",
        id: host.root.id,
        children: [
          {
            ...stale,
            state: {
              ...stale.state,
              control: { ...stale.state.control, value: "99", min: -5, max: 5, step: 2 },
              semantics: {
                ...stale.state.semantics,
                valueNow: 99,
                valueMin: -5,
                valueMax: 5,
              },
            },
          },
          ...host.sliders.slice(1).map((slider) => slider.snapshot()),
        ],
      },
      { type: "control", id: first.id, changes: { value: "75", enabled: false } },
      {
        type: "semantics",
        id: first.id,
        changes: { valueNow: 75, valueMin: 0, valueMax: 75, label: "preserved label" },
      },
    ]);
    host.tree.scene.apply(staging.patches);
    staging.complete();
    expect(host.tree.scene.get(first.id).state).toMatchObject({
      control: { value: "0", min: 0, max: 100, step: 1, enabled: false },
      semantics: { valueNow: 0, valueMin: 0, valueMax: 100, label: "preserved label" },
    });
  } finally {
    host.dispose();
  }
});

test("prepared Slider patch staging isolates fresh values and retires detached ledgers", () => {
  const host = mechanicalFixture();
  try {
    const fresh = new Slider(60, 0, 120, 10);
    const insertion = host.renderer.prepareSliderPatchStaging(host.tree, [
      {
        type: "children",
        id: host.root.id,
        children: [...host.sliders.map((slider) => slider.snapshot()), fresh.snapshot()],
      },
    ]);
    host.tree.scene.apply(insertion.patches);
    insertion.complete();
    expect(host.tree.pendingSliderProjections.has(fresh.id)).toBe(true);
    const staged = host.tree.scene.get(fresh.id).state;
    expect([
      staged.control.value,
      staged.control.min,
      staged.control.max,
      staged.control.step,
    ]).toEqual([undefined, undefined, undefined, undefined]);
    expect([
      staged.semantics.valueNow,
      staged.semantics.valueMin,
      staged.semantics.valueMax,
    ]).toEqual([undefined, undefined, undefined]);
    const initial = host.renderer.prepareSliderProjection(host.tree, 1, {
      id: fresh.id,
      value: "60",
      min: 0,
      max: 120,
      step: 10,
    });
    initial.commit();
    expect(host.tree.pendingSliderProjections.has(fresh.id)).toBe(false);
    initial.rollback();
    expect(host.tree.pendingSliderProjections.has(fresh.id)).toBe(true);
    const accepted = host.renderer.prepareSliderProjection(host.tree, 2, {
      id: fresh.id,
      value: "60",
      min: 0,
      max: 120,
      step: 10,
    });
    accepted.commit();
    accepted.publish();
    expect(host.tree.scene.get(fresh.id).state).toMatchObject({
      control: { value: "60", min: 0, max: 120, step: 10 },
      semantics: { valueNow: 60, valueMin: 0, valueMax: 120 },
    });

    const retiring = host.sliders[0];
    const retirement = host.renderer.prepareSliderPatchStaging(host.tree, [
      {
        type: "children",
        id: host.root.id,
        children: [...host.sliders.slice(1).map((slider) => slider.snapshot()), fresh.snapshot()],
      },
    ]);
    host.tree.scene.apply(retirement.patches);
    retirement.complete();
    expect(host.tree.sliderProjections.has(retiring.id)).toBe(false);
    expect(() =>
      host.renderer.prepareSliderProjection(host.tree, 1, {
        id: retiring.id,
        value: "0",
        min: 0,
        max: 100,
        step: 1,
      }),
    ).toThrow("not a Slider");
  } finally {
    host.dispose();
  }
});

test("slider track click and captured drag emit input then one committed change", () => {
  const host = fixture();
  const slider = host.sliders[0];
  const events: string[] = [];
  slider.onInput((value) => events.push(`input:${String(value)}`));
  slider.onChangeEvent((event) => {
    events.push(`change:${event.value}`);
  });
  try {
    const delivery = host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9 });
    expect(delivery).toMatchObject({
      handled: true,
      response: { type: "ignored" },
      nativeDefault: "suppress",
    });
    expect(slider.state.control.value).toBe("50");
    expect(events).toEqual(["input:50"]);
    host.renderer.pointer(host.tree, { type: "move", x: 300, y: 150 });
    expect(slider.state.control.value).toBe("100");
    host.renderer.pointer(host.tree, { type: "up", x: 300, y: 150 });
    expect(events).toEqual(["input:50", "input:100", "change:100"]);
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    expect(host.tree.hover).toBeNull();
    slider.value(50).flush();
    events.length = 0;
    // Pressing the thumb does not jump; movement maps its center to the pointer.
    host.renderer.pointer(host.tree, { type: "down", x: 65, y: 9 });
    expect(events).toEqual([]);
    host.renderer.pointer(host.tree, { type: "move", x: 76.7, y: 9 });
    expect(slider.state.control.value).toBe("58");
    host.renderer.pointer(host.tree, { type: "cancel", x: 76.7, y: 9 });
    expect(events).toEqual(["input:58"]);
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
  } finally {
    host.dispose();
  }
});

test("Slider input callback routing response propagates through synchronous capture", () => {
  const host = fixture();
  const slider = host.sliders[0];
  slider.onPointerEvent(() => ({ type: "stop-propagation" }));
  slider.onInputEvent(() => ({ type: "prevent-default" }));
  try {
    expect(host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9 })).toMatchObject({
      handled: true,
      response: { type: "consume" },
      nativeDefault: "suppress",
    });
    host.renderer.pointer(host.tree, { type: "cancel", x: 67.5, y: 9 });
  } finally {
    host.dispose();
  }
});

test("coalesced Slider detach and reinsert retires the old route and accepts fresh input", () => {
  const host = fixture();
  const slider = host.sliders[0];
  const changes: number[] = [];
  slider.onChangeEvent((event) => changes.push(Number(event.value)));
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9, pointerId: 31 });
    host.root.remove(slider);
    host.root.insert(slider, 0).flush();
    expect(() =>
      host.renderer.pointer(host.tree, { type: "up", x: 130, y: 9, pointerId: 31 }),
    ).not.toThrow();
    expect(changes).toEqual([]);
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    host.renderer.pointer(host.tree, { type: "down", x: 15, y: 9, pointerId: 32 });
    host.renderer.pointer(host.tree, { type: "up", x: 15, y: 9, pointerId: 32 });
    expect(changes).toHaveLength(1);
    expect(host.tree.scene.get(slider.id).state.semantics.valueNow).toBe(
      Number(slider.state.control.value),
    );
  } finally {
    host.dispose();
  }
});

test("reentrant Slider remount preserves the newer pointer owned by its new controller", () => {
  const host = fixture();
  const slider = host.sliders[0];
  const changes: number[] = [];
  let remount = true;
  slider.onInput(() => {
    if (!remount) return;
    remount = false;
    host.root.remove(slider);
    host.root.insert(slider, 0).flush();
    host.renderer.pointer(host.tree, { type: "down", x: 100, y: 9, pointerId: 52 });
  });
  slider.onChangeEvent((event) => changes.push(Number(event.value)));
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9, pointerId: 51 });
    expect(host.tree.sliderPointerOperations.has(52)).toBe(true);
    host.renderer.pointer(host.tree, { type: "up", x: 100, y: 9, pointerId: 52 });
    expect(changes).toEqual([Number(slider.state.control.value)]);
    expect(changes[0]).toBeGreaterThan(50);
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
  } finally {
    host.dispose();
  }
});

test("failed initial Slider projection rolls back and retries the same attachment", () => {
  const host = fixture();
  const fresh = new Slider(25);
  const prepare = host.renderer.prepareSliderProjection.bind(host.renderer);
  let failCommit = true;
  host.renderer.prepareSliderProjection = (tree, revision, value) => {
    const prepared = prepare(tree, revision, value);
    if (value.id !== fresh.id || !failCommit) return prepared;
    return {
      commit: () => {
        prepared.commit();
        failCommit = false;
        throw new Error("scripted initial Slider projection failure");
      },
      rollback: prepared.rollback.bind(prepared),
      publish: prepared.publish.bind(prepared),
    };
  };
  try {
    expect(() => {
      host.root.insert(fresh, 0).flush();
    }).toThrow("scripted initial Slider projection failure");
    expect(host.tree.pendingSliderProjections.has(fresh.id)).toBe(true);
    expect(host.renderer.readInputAvailability(host.tree, fresh.id)).toEqual({
      attached: true,
      displayed: false,
    });
    host.mounted.flush();
    expect(host.tree.pendingSliderProjections.has(fresh.id)).toBe(false);
    expect(host.renderer.readInputAvailability(host.tree, fresh.id)).toEqual({
      attached: true,
      displayed: true,
    });
    fresh.focus();
    expect(host.renderer.key(host.tree, "ArrowRight")).toBe(true);
    expect(fresh.state.control.value).toBe("26");
    expect(host.tree.scene.get(fresh.id).state.semantics.valueNow).toBe(26);
  } finally {
    host.renderer.prepareSliderProjection = prepare;
    host.dispose();
  }
});

test("persistent Slider admission failure stays isolated and retries once per explicit flush", async () => {
  const host = fixture();
  const fresh = new Slider(25);
  let inputs = 0;
  fresh.onInput(() => inputs++);
  const prepare = host.renderer.prepareSliderProjection.bind(host.renderer);
  let attempts = 0;
  host.renderer.prepareSliderProjection = (tree, revision, value) => {
    const prepared = prepare(tree, revision, value);
    if (value.id !== fresh.id) return prepared;
    attempts++;
    return {
      commit: () => {
        prepared.commit();
        throw new Error("persistent initial Slider projection failure");
      },
      rollback: prepared.rollback.bind(prepared),
      publish: prepared.publish.bind(prepared),
    };
  };
  try {
    expect(() => {
      host.root.insert(fresh, 0).flush();
    }).toThrow("persistent initial Slider projection failure");
    expect(attempts).toBe(1);
    await Promise.resolve();
    expect(attempts).toBe(1);
    expect(host.renderer.readInputAvailability(host.tree, fresh.id)).toEqual({
      attached: true,
      displayed: false,
    });
    host.tree.flush();
    const rect = host.tree.layout.get(fresh.id).contentRect;
    host.renderer.draw(host.tree);
    const image = host.surface.makeImageSnapshot();
    try {
      expect(
        Array.from(
          requireFixture(
            image.readPixels(
              Math.floor(rect.left + rect.width / 2),
              Math.floor(rect.top + rect.height / 2),
              {
                width: 1,
                height: 1,
                colorType: kit.ColorType.RGBA_8888,
                alphaType: kit.AlphaType.Unpremul,
                colorSpace: kit.ColorSpace.SRGB,
              },
            ),
            "skia-slider.test.ts:829: expected image.readPixels( Math.floor(rect.left + rect.width / 2), Math.floor(rect.top + rect.height / 2), { width: 1, height: 1, colorType: kit.ColorType.RGBA",
          ),
        ),
      ).toEqual([255, 255, 255, 255]);
    } finally {
      image.delete();
    }
    host.renderer.pointer(host.tree, {
      type: "down",
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      pointerId: 41,
    });
    host.renderer.pointer(host.tree, {
      type: "up",
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      pointerId: 41,
    });
    expect(inputs).toBe(0);
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(() => {
      host.mounted.flush();
    }).toThrow("persistent initial Slider projection failure");
    expect(attempts).toBe(2);
    expect(() => {
      host.mounted.flush();
    }).toThrow("persistent initial Slider projection failure");
    expect(attempts).toBe(3);
    host.renderer.prepareSliderProjection = prepare;
    host.mounted.flush();
    expect(host.renderer.readInputAvailability(host.tree, fresh.id)).toEqual({
      attached: true,
      displayed: true,
    });
  } finally {
    host.renderer.prepareSliderProjection = prepare;
    host.dispose();
  }
});

test("a no-op key at the bound does not steal a dirty pointer commit", () => {
  const host = fixture();
  const slider = host.sliders[0];
  const events: string[] = [];
  slider.onInput((value) => events.push(`input:${String(value)}`));
  slider.onChangeEvent((event) => events.push(`change:${event.value}`));
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9, pointerId: 21 });
    host.renderer.pointer(host.tree, { type: "move", x: 130, y: 9, pointerId: 21 });
    expect(slider.state.control.value).toBe("100");
    expect(host.renderer.key(host.tree, "ArrowRight")).toBe(true);
    host.renderer.pointer(host.tree, { type: "up", x: 130, y: 9, pointerId: 21 });
    expect(events.at(-1)).toBe("change:100");
    expect(events.filter((event) => event.startsWith("change:"))).toEqual(["change:100"]);
  } finally {
    host.dispose();
  }
});

test("disabling or hiding an ancestor retires held Slider capture and active projection", () => {
  const host = fixture();
  const slider = host.sliders[0];
  const assertRetired = () => {
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    expect(host.tree.sliderActive.has(slider.id)).toBe(false);
  };
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9, pointerId: 22 });
    expect(host.tree.sliderActive.has(slider.id)).toBe(true);
    slider.control({ enabled: false }).flush();
    assertRetired();

    slider.control({ enabled: true }).flush();
    host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9, pointerId: 23 });
    expect(host.tree.sliderActive.has(slider.id)).toBe(true);
    host.root.hidden().flush();
    assertRetired();
  } finally {
    host.dispose();
  }
});

test("slider drag cancels when disabled or disposed from input", () => {
  const host = fixture();
  let changes = 0;
  const slider = host.sliders[0];
  slider.onInput(() => {
    slider.control({ enabled: false }).flush();
  });
  slider.onChangeEvent(() => {
    changes++;
  });
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9 });
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    host.renderer.pointer(host.tree, { type: "move", x: 130, y: 9 });
    host.renderer.pointer(host.tree, { type: "up", x: 130, y: 9 });
    expect(slider.state.control.value).toBe("50");
    expect(changes).toBe(0);
    host.sliders[1].onInput(() => {
      host.mounted.dispose();
    });
    expect(() => host.renderer.pointer(host.tree, { type: "down", x: 120, y: 35 })).not.toThrow();
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    expect(host.tree.hover).toBeNull();
    expect(host.tree.hoverPointerId).toBeNull();
  } finally {
    host.dispose();
  }
});

test("slider dragging projects points through transformed ancestors", () => {
  const host = fixture();
  try {
    host.root.translate(20, 10).scale(2).transformOrigin("left", "top").flush();
    host.renderer.pointer(host.tree, { type: "down", x: 155, y: 28 });
    expect(host.sliders[0].state.control.value).toBe("50");
    host.renderer.pointer(host.tree, { type: "move", x: 274, y: 28 });
    expect(host.sliders[0].state.control.value).toBe("100");
    host.renderer.pointer(host.tree, { type: "up", x: 274, y: 28 });
  } finally {
    host.dispose();
  }
});

test("pointer leave retires slider hover without interrupting a captured drag", () => {
  const host = fixture();
  const slider = host.sliders[0];
  let changes = 0;
  slider.onChangeEvent(() => changes++);
  try {
    slider.focus();
    host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9, pointerId: 41 });
    const valueAtLeave = slider.state.control.value;
    const captureAtLeave = host.tree.captures.get(41);
    const operationAtLeave = host.tree.sliderPointerOperations.get(41);
    expect(host.tree.hover).toBe(slider.id);

    expect(host.renderer.pointerLeave(host.tree, 41)).toBe(true);
    expect(host.tree.hover).toBeNull();
    expect(host.tree.captures.get(41)).toBe(captureAtLeave);
    expect(host.tree.sliderPointerOperations.get(41)).toBe(operationAtLeave);
    expect(host.tree.activePointers.has(41)).toBe(true);
    expect(host.tree.focus).toBe(slider.id);
    expect(slider.state.control.value).toBe(valueAtLeave);

    host.renderer.pointer(host.tree, { type: "move", x: 100, y: 9, pointerId: 41 });
    expect(host.tree.hover).toBe(slider.id);
    expect(Number(slider.state.control.value)).toBeGreaterThan(Number(valueAtLeave));
    host.renderer.pointer(host.tree, { type: "up", x: 100, y: 9, pointerId: 41 });
    expect(changes).toBe(1);
    expect(host.tree.captures.has(41)).toBe(false);
    expect(host.tree.sliderPointerOperations.has(41)).toBe(false);
  } finally {
    host.dispose();
  }
});

test("Slider presentation cursor tracks disabled, thumb, active, and authored states", () => {
  const host = fixture();
  const slider = host.sliders[0];
  let inputs = 0;
  let changes = 0;
  slider.onInput(() => inputs++);
  slider.onChangeEvent(() => changes++);
  try {
    host.renderer.pointer(host.tree, { type: "move", x: 30, y: 9, pointerId: 61 });
    expect(host.renderer.pointerCursor(host.tree)).toBe("pointer");
    slider.control({ enabled: false }).flush();
    expect(host.renderer.pointerCursor(host.tree)).toBe("not-allowed");
    expect(host.tree.hover).toBe(slider.id);
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    expect(host.tree.focus).toBeNull();
    expect(slider.state.control.value).toBe("0");
    host.renderer.pointer(host.tree, { type: "down", x: 30, y: 9, pointerId: 63 });
    host.renderer.pointer(host.tree, { type: "up", x: 30, y: 9, pointerId: 63 });
    expect(inputs).toBe(0);
    expect(changes).toBe(0);
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    expect(host.tree.focus).toBeNull();
    expect(slider.state.control.value).toBe("0");

    host.renderer.pointer(host.tree, { type: "move", x: 10, y: 9, pointerId: 61 });
    expect(host.renderer.pointerCursor(host.tree)).toBe("pointer");
    host.renderer.pointer(host.tree, { type: "move", x: 30, y: 9, pointerId: 61 });
    expect(host.renderer.pointerCursor(host.tree)).toBe("not-allowed");
    slider.cursor("crosshair").flush();
    host.renderer.pointer(host.tree, { type: "move", x: 30, y: 9, pointerId: 61 });
    expect(host.renderer.pointerCursor(host.tree)).toBe("crosshair");
    host.renderer.pointer(host.tree, { type: "move", x: 10, y: 9, pointerId: 61 });
    expect(host.renderer.pointerCursor(host.tree)).toBe("pointer");

    slider.control({ enabled: true }).flush();
    host.renderer.pointer(host.tree, { type: "down", x: 10, y: 9, pointerId: 61 });
    expect(host.renderer.pointerCursor(host.tree)).toBe("grabbing");
    const activeOperation = host.tree.sliderPointerOperations.get(61);
    host.renderer.pointer(host.tree, { type: "move", x: 300, y: 150, pointerId: 61 });
    expect(host.renderer.pointerCursor(host.tree)).toBeNull();
    expect(host.tree.sliderPointerOperations.get(61)).toBe(activeOperation);
    host.renderer.pointer(host.tree, { type: "move", x: 10, y: 9, pointerId: 61 });
    expect(host.renderer.pointerCursor(host.tree)).toBe("grabbing");
    host.renderer.pointer(host.tree, { type: "up", x: 10, y: 9, pointerId: 61 });
    expect(host.renderer.pointerCursor(host.tree)).toBe("pointer");
    for (const member of host.sliders) host.root.remove(member);
    host.root.flush();
    expect(host.renderer.pointerCursor(host.tree)).toBeNull();
    expect(host.tree.hover).toBeNull();
  } finally {
    host.dispose();
  }
});

test("Slider thumb cursor uses transformed ancestor geometry", () => {
  const host = fixture();
  try {
    host.sliders[0].value(50).flush();
    host.root.translate(20, 10).scale(2).transformOrigin("left", "top").flush();
    host.renderer.pointer(host.tree, { type: "move", x: 155, y: 28, pointerId: 62 });
    expect(host.renderer.pointerCursor(host.tree)).toBe("pointer");
    host.renderer.pointer(host.tree, { type: "down", x: 155, y: 28, pointerId: 62 });
    expect(host.renderer.pointerCursor(host.tree)).toBe("grabbing");
    host.renderer.pointer(host.tree, { type: "up", x: 155, y: 28, pointerId: 62 });
    host.renderer.pointer(host.tree, { type: "move", x: 30, y: 28, pointerId: 62 });
    expect(host.renderer.pointerCursor(host.tree)).toBe("pointer");
  } finally {
    host.dispose();
  }
});

test("disabled Slider hover paints without entering semantic input", () => {
  const host = fixture();
  const slider = host.sliders[3];
  const pixels = () => {
    host.renderer.draw(host.tree);
    const image = host.surface.makeImageSnapshot();
    try {
      return requireFixture(
        image.readPixels(0, 0, {
          width: 160,
          height: 104,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-slider.test.ts:1074: expected image.readPixels(0, 0, { width: 160, height: 104, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SR",
      );
    } finally {
      image.delete();
    }
  };
  try {
    const neutral = pixels();
    host.renderer.pointer(host.tree, { type: "move", x: 67.5, y: 87, pointerId: 64 });
    const hovered = pixels();
    let changed = 0;
    let max = 0;
    for (let index = 0; index < neutral.length; index += 4) {
      let pixelChanged = false;
      for (let channel = 0; channel < 3; channel++) {
        const delta = Math.abs(neutral[index + channel] - hovered[index + channel]);
        max = Math.max(max, delta);
        pixelChanged ||= delta > 0;
      }
      changed += Number(pixelChanged);
    }
    expect(host.tree.hover).toBe(slider.id);
    expect(changed).toBe(140);
    expect(max).toBe(10);
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    expect(host.tree.focus).toBeNull();
    expect(slider.state.control.value).toBe("50");
  } finally {
    host.dispose();
  }
});

test("a reentrant pointer observation supersedes an older Slider hover correction", () => {
  const host = fixture();
  const [first, second] = host.sliders;
  first.onInput(() => {
    host.renderer.pointer(host.tree, { type: "move", x: 67.5, y: 35, pointerId: 42 });
  });
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9, pointerId: 41 });
    expect(host.tree.hover).toBe(second.id);
    expect(host.tree.hoverPointerId).toBe(42);
    host.renderer.pointer(host.tree, { type: "cancel", x: 67.5, y: 9, pointerId: 41 });
    expect(host.tree.hover).toBe(second.id);
    expect(host.tree.hoverPointerId).toBe(42);
  } finally {
    host.dispose();
  }
});

test("a reentrant outside press supersedes hover before an outer Slider down", () => {
  const host = fixture();
  const second = host.sliders[1];
  second.onOutsidePressEvent(() => {
    host.renderer.pointer(host.tree, { type: "move", x: 67.5, y: 35, pointerId: 42 });
  });
  host.root.flush();
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9, pointerId: 41 });
    expect(host.tree.hover).toBe(second.id);
    expect(host.tree.hoverPointerId).toBe(42);
    host.renderer.pointer(host.tree, { type: "cancel", x: 67.5, y: 9, pointerId: 41 });
    expect(host.tree.hover).toBe(second.id);
    expect(host.tree.hoverPointerId).toBe(42);
  } finally {
    host.dispose();
  }
});

test("zero-travel and singular drag geometry preserve value and still retire capture", () => {
  const host = fixture();
  const slider = host.sliders[0];
  try {
    slider.w(5).flush();
    host.tree.flush();
    const narrow = host.tree.layout.get(slider.id).contentRect;
    expect(narrow.width).toBeLessThanOrEqual(
      2 * SLIDER_DEFAULTS.borderWidth + SLIDER_DEFAULTS.thumbWidth,
    );
    host.renderer.pointer(host.tree, {
      type: "down",
      x: narrow.left + narrow.width / 2,
      y: narrow.top + narrow.height / 2,
      pointerId: 16,
    });
    host.renderer.pointer(host.tree, {
      type: "up",
      x: narrow.left + narrow.width / 2,
      y: narrow.top + narrow.height / 2,
      pointerId: 16,
    });
    expect(slider.state.control.value).toBe("0");
    expect(host.tree.sliderPointerOperations.size).toBe(0);

    slider.w(129).flush();
    host.renderer.pointer(host.tree, { type: "down", x: 65, y: 9, pointerId: 17 });
    const accepted = slider.state.control.value;
    slider.scale(0).flush();
    host.renderer.pointer(host.tree, { type: "move", x: 120, y: 9, pointerId: 17 });
    host.renderer.pointer(host.tree, { type: "up", x: 120, y: 9, pointerId: 17 });
    expect(slider.state.control.value).toBe(accepted);
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
  } finally {
    host.dispose();
  }
});

test("slider pointer defaults respect cancellation and detach releases a drag", () => {
  const host = fixture();
  const slider = host.sliders[0];
  let cancel = true;
  slider.onPointerEvent(() => (cancel ? { type: "prevent-default" } : { type: "ignored" }));
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9 });
    expect(slider.state.control.value).toBe("0");
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    host.renderer.pointer(host.tree, { type: "up", x: 67.5, y: 9 });
    cancel = false;
    host.renderer.pointer(host.tree, { type: "down", x: 67.5, y: 9 });
    expect(slider.state.control.value).toBe("50");
    host.root.remove(slider);
    host.mounted.flush();
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);
    host.renderer.pointer(host.tree, { type: "move", x: 130, y: 9 });
    host.renderer.pointer(host.tree, { type: "up", x: 130, y: 9 });
    expect(slider.state.control.value).toBe("50");
  } finally {
    host.dispose();
  }
});

test("slider intrinsic geometry and value-dependent thumb paint", async () => {
  const { sliders, surface, renderer, mounted, text, tree } = fixture();
  try {
    renderer.draw(tree);
    expect(
      sliders.map((slider) => {
        const { left, top, width, height } = slider.rect();
        return { left, top, width, height };
      }),
    ).toEqual([0, 26, 52, 78].map((top) => ({ left: 4, top, width: 129, height: 18 })));
    const snapshot = surface.makeImageSnapshot();
    try {
      await Bun.write(
        join(tmpdir(), "yore-slider-skia.png"),
        requireFixture(
          snapshot.encodeToBytes(),
          "skia-slider.test.ts:1227: expected snapshot.encodeToBytes()",
        ),
      );
      const pixel = (x: number, y: number) =>
        Array.from(
          requireFixture(
            snapshot.readPixels(x, y, {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-slider.test.ts:1230: expected snapshot.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
          ),
        );
      expect(pixel(8, 4)).not.toEqual([255, 255, 255, 255]);
      expect(pixel(4, 4)).toEqual([255, 255, 255, 255]);
      expect(pixel(68, 30)).not.toEqual([255, 255, 255, 255]);
      expect(pixel(128, 56)).not.toEqual([255, 255, 255, 255]);
      expect(pixel(132, 56)).toEqual([255, 255, 255, 255]);
      expect(pixel(8, 30)).toEqual([255, 255, 255, 255]);
      expect(pixel(68, 82)).not.toEqual(pixel(68, 30));
    } finally {
      snapshot.delete();
    }
    sliders[0].value(100).flush();
    renderer.draw(tree);
    const updated = surface.makeImageSnapshot();
    try {
      const bytes = requireFixture(
        updated.readPixels(0, 4, {
          width: 160,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-slider.test.ts:1252: expected updated.readPixels(0, 4, { width: 160, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SR",
      );
      expect(Array.from(bytes.slice(8 * 4, 9 * 4))).toEqual([255, 255, 255, 255]);
      expect(Array.from(bytes.slice(128 * 4, 129 * 4))).not.toEqual([255, 255, 255, 255]);
    } finally {
      updated.delete();
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

const verticalFixture = () => fixture(verticalSliderFixture, 104, 140);

test("vertical slider intrinsic geometry is the horizontal box transposed, min at the bottom", async () => {
  const { sliders, surface, renderer, mounted, text, tree } = verticalFixture();
  try {
    renderer.draw(tree);
    expect(
      sliders.map((slider) => {
        const { left, top, width, height } = slider.rect();
        return { left, top, width, height };
      }),
    ).toEqual([0, 26, 52, 78].map((left) => ({ left, top: 4, width: 18, height: 129 })));
    const snapshot = surface.makeImageSnapshot();
    try {
      await Bun.write(
        join(tmpdir(), "yore-vertical-slider-skia.png"),
        requireFixture(
          snapshot.encodeToBytes(),
          "skia-slider.test.ts:1285: expected snapshot.encodeToBytes()",
        ),
      );
      const pixel = (x: number, y: number) =>
        Array.from(
          requireFixture(
            snapshot.readPixels(x, y, {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "skia-slider.test.ts:1288: expected snapshot.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRG",
          ),
        );
      const white = [255, 255, 255, 255];
      // Value 0: the 14 × 10 thumb sits on the bottom edge (y 122..132).
      expect(pixel(3, 127)).not.toEqual(white);
      expect(pixel(15, 127)).not.toEqual(white);
      expect(pixel(1, 127)).toEqual(white);
      expect(pixel(3, 60)).toEqual(white);
      // Value 100: on the top edge (y 5..15).
      expect(pixel(55, 10)).not.toEqual(white);
      expect(pixel(55, 127)).toEqual(white);
      // Value 50: centred along the travel (y 63.5..73.5).
      expect(pixel(29, 68)).not.toEqual(white);
      expect(pixel(29, 20)).toEqual(white);
      // The track is 4 px wide, centred across the box.
      expect(pixel(59, 60)).not.toEqual(white);
      expect(pixel(57, 60)).toEqual(white);
      // Disabled paints dimmer than the enabled twin.
      expect(pixel(81, 68)).not.toEqual(pixel(29, 68));
    } finally {
      snapshot.delete();
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("vertical slider track press, drag and cancel map bottom to min and top to max", () => {
  const host = verticalFixture();
  const slider = host.sliders[0];
  const events: string[] = [];
  slider.onInput((value) => events.push(`input:${String(value)}`));
  slider.onChangeEvent((event) => {
    events.push(`change:${event.value}`);
  });
  try {
    host.renderer.pointer(host.tree, { type: "down", x: 9, y: 69.5 });
    expect(slider.state.control.value).toBe("50");
    host.renderer.pointer(host.tree, { type: "move", x: 300, y: -40 });
    expect(slider.state.control.value).toBe("100");
    host.renderer.pointer(host.tree, { type: "move", x: 9, y: 400 });
    expect(slider.state.control.value).toBe("0");
    host.renderer.pointer(host.tree, { type: "move", x: 9, y: 10 });
    host.renderer.pointer(host.tree, { type: "up", x: 9, y: 10 });
    expect(events).toEqual(["input:50", "input:100", "input:0", "input:100", "change:100"]);
    expect(host.tree.sliderPointerOperations.size).toBe(0);
    expect(host.tree.captures.size).toBe(0);

    slider.value(50).flush();
    events.length = 0;
    // Pressing the thumb does not jump; movement maps its centre to the pointer.
    host.renderer.pointer(host.tree, { type: "down", x: 9, y: 66 });
    expect(events).toEqual([]);
    expect(host.renderer.pointerCursor(host.tree)).toBe("grabbing");
    host.renderer.pointer(host.tree, { type: "move", x: 9, y: 60.3 });
    expect(slider.state.control.value).toBe("58");
    host.renderer.pointer(host.tree, { type: "cancel", x: 9, y: 60.3 });
    expect(events).toEqual(["input:58"]);
    expect(host.tree.captures.size).toBe(0);

    // Across the box is not along it: x never moves the value.
    host.renderer.pointer(host.tree, { type: "down", x: 1, y: 69.5, pointerId: 7 });
    host.renderer.pointer(host.tree, { type: "move", x: 17, y: 69.5, pointerId: 7 });
    host.renderer.pointer(host.tree, { type: "up", x: 17, y: 69.5, pointerId: 7 });
    expect(slider.state.control.value).toBe("50");

    // Disabled takes no pointer input at all.
    const disabled = host.sliders[3];
    host.renderer.pointer(host.tree, { type: "down", x: 87, y: 10, pointerId: 8 });
    host.renderer.pointer(host.tree, { type: "up", x: 87, y: 10, pointerId: 8 });
    expect(disabled.state.control.value).toBe("50");
    expect(host.renderer.pointerCursor(host.tree)).toBe("not-allowed");
  } finally {
    host.dispose();
  }
});

test("vertical slider keys match horizontal: Up/Right increase, Down/Left decrease", () => {
  const host = verticalFixture();
  const slider = host.sliders[1];
  const events: string[] = [];
  slider.onChangeEvent((event) => {
    events.push(event.value);
  });
  try {
    slider.focus();
    for (const key of [
      "ArrowUp",
      "ArrowRight",
      "ArrowDown",
      "ArrowLeft",
      "PageUp",
      "PageDown",
      "Home",
      "ArrowDown",
      "End",
      "ArrowUp",
    ])
      expect(host.renderer.key(host.tree, key)).toBe(true);
    expect(events).toEqual(["51", "52", "51", "50", "60", "50", "0", "100"]);
    slider.control({ enabled: false }).flush();
    host.renderer.key(host.tree, "Home");
    expect(slider.state.control.value).toBe("100");
  } finally {
    host.dispose();
  }
});

test("toggling orientation after mount re-lays out and re-maps the pointer", () => {
  const host = fixture(verticalSliderFixture, 104, 140);
  const slider = host.sliders[0];
  try {
    slider.vertical(false).flush();
    host.renderer.draw(host.tree);
    // Horizontal again: 18 tall with inline margins (the 104 px row shrinks
    // its width below the intrinsic 129).
    expect(slider.rect()).toMatchObject({ left: 4, top: 0, height: 18 });
    slider.vertical().flush();
    host.renderer.draw(host.tree);
    expect(slider.rect()).toMatchObject({ left: 0, top: 4, width: 18, height: 129 });
    host.renderer.pointer(host.tree, { type: "down", x: 9, y: 69.5 });
    host.renderer.pointer(host.tree, { type: "up", x: 9, y: 69.5 });
    expect(slider.state.control.value).toBe("50");
  } finally {
    host.dispose();
  }
});

test("a scaled slider's thumb sits at the scaled fraction and each mark paints at its geometry", async () => {
  const scale = [
    { from: 1790, to: 1980, share: 0.2 },
    { from: 1980, to: 1992, share: 0.4 },
    { from: 1992, to: 2025, share: 0.4 },
  ];
  const marks = [
    { value: 1900, tone: "none" as const, label: "1900", pageStop: false },
    { value: 1980, label: "1980" },
    { value: 1984, tone: "hollow" as const, label: "1984" },
    { value: 2000, tone: "hollow" as const },
    { value: 2010, tone: "hatched" as const, pageStop: false },
  ];
  const build = () => {
    const root = new Box()
      .flow("column")
      .w(240)
      .h(60)
      .items("start")
      .background(Color.rgb(255, 255, 255));
    const slider = new Slider(1850, 1790, 2025, 1).w(232).valueScale(scale).marks(marks);
    root.children([slider]);
    return { root, sliders: [slider] };
  };
  const ui = new Uint8Array(
    readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
  );
  const { sliders, surface, renderer, mounted, text, tree } = fixture(build, 240, 60, { ui });
  try {
    renderer.draw(tree);
    const slider = requireFixture(sliders[0], "scaled slider fixture");
    const rect = slider.rect();
    expect(rect.height).toBe(SLIDER_DEFAULTS.height + sliderLabelRowHeight());
    const content: Rect = {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
    };
    const snapshot = surface.makeImageSnapshot();
    try {
      await Bun.write(
        join(tmpdir(), "yore-slider-skia-marks.png"),
        requireFixture(snapshot.encodeToBytes(), "marks snapshot bytes"),
      );
      const pixel = (x: number, y: number) =>
        Array.from(
          requireFixture(
            snapshot.readPixels(Math.floor(x), Math.floor(y), {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "marks snapshot pixel",
          ),
        );
      const white = [255, 255, 255, 255];
      const range = { min: 1790, max: 2025 };
      // The thumb is at 1850's scaled fraction, not its linear one.
      const { thumb } = sliderGeometry(
        content,
        { ...range, value: 1850 },
        "horizontal",
        scale,
        marks,
      );
      const linear = sliderGeometry(content, { ...range, value: 1850 }, "horizontal");
      expect(Math.abs(thumb.left - linear.thumb.left)).toBeGreaterThan(20);
      expect(pixel(thumb.left + thumb.width / 2, thumb.top + 1)).not.toEqual(white);
      expect(pixel(linear.thumb.left + linear.thumb.width / 2, thumb.top + 1)).toEqual(white);
      const band = sliderTrackBand(content, true);
      const placed = sliderMarkGeometry(content, range, scale, marks, "horizontal");
      expect(placed.map((mark) => mark.tone)).toEqual([
        "none",
        "solid",
        "hollow",
        "hollow",
        "hatched",
      ]);
      for (const mark of placed) {
        const box = sliderMarkBox(band, mark, "horizontal");
        if (!box) {
          // A label-only mark paints nothing on the track.
          expect(pixel(mark.at, band.top + (band.height - SLIDER_DEFAULTS.markHeight) / 2)).toEqual(
            white,
          );
          continue;
        }
        // The box's top row lies above the 4px track: only the mark paints it.
        if (mark.tone === "solid") {
          expect(pixel(box.left + 1, box.top)).not.toEqual(white);
        } else if (mark.tone === "hollow") {
          expect(pixel(box.left, box.top)).not.toEqual(white);
          expect(pixel(box.right - 1, box.bottom - 1)).not.toEqual(white);
          expect(pixel(box.left + 1, box.top + 1)).toEqual(white);
        } else {
          let inked = 0;
          for (let x = box.left; x < box.right; x++)
            for (const y of [box.top, box.top + 1, box.bottom - 2, box.bottom - 1])
              if (pixel(x, y).join() !== white.join()) inked++;
          expect(inked).toBeGreaterThan(0);
          // A hatch is open: not every pixel of its top row is inked.
          expect(pixel(box.left, box.top)).toEqual(white);
        }
      }
      // Labels sit in the row under the track.
      let labelInk = 0;
      for (let y = band.bottom; y < content.bottom; y++)
        for (let x = content.left; x < content.right; x++)
          if (pixel(x, y).join() !== white.join()) labelInk++;
      expect(labelInk).toBeGreaterThan(0);
    } finally {
      snapshot.delete();
    }
  } finally {
    mounted.dispose();
    text.dispose();
    surface.dispose();
  }
});

test("a track press at a mark lands on the mark's value through the scale", () => {
  const scale = [
    { from: 0, to: 80, share: 1 },
    { from: 80, to: 100, share: 3 },
  ];
  const build = () => {
    const root = new Box()
      .flow("column")
      .w(240)
      .h(40)
      .items("start")
      .background(Color.rgb(255, 255, 255));
    const slider = new Slider(0, 0, 100, 1)
      .w(232)
      .valueScale(scale)
      .marks([{ value: 90 }]);
    root.children([slider]);
    return { root, sliders: [slider] };
  };
  const host = fixture(build, 240, 40);
  try {
    host.renderer.draw(host.tree);
    const slider = requireFixture(host.sliders[0], "scaled slider");
    const rect = slider.rect();
    const content: Rect = {
      ...rect,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
    };
    const [mark] = sliderMarkGeometry(
      content,
      { min: 0, max: 100 },
      scale,
      [{ value: 90 }],
      "horizontal",
    );
    const at = requireFixture(mark, "mark geometry").at;
    const values: number[] = [];
    slider.onChangeEvent((event) => {
      values.push(Number(event.value));
    });
    const y = rect.top + rect.height / 2;
    host.renderer.pointer(host.tree, { type: "down", x: at, y });
    host.renderer.pointer(host.tree, { type: "up", x: at, y });
    expect(slider.getValue()).toBe(90);
    expect(values).toEqual([90]);
    // Real keys: an arrow moves one value unit, PageUp the next page-stop mark.
    slider.marks([{ value: 90 }, { value: 95, pageStop: false }, { value: 97 }]).flush();
    slider.focus();
    expect(host.renderer.key(host.tree, "ArrowRight")).toBe(true);
    expect(slider.getValue()).toBe(91);
    expect(host.renderer.key(host.tree, "PageUp")).toBe(true);
    expect(slider.getValue()).toBe(97);
    expect(host.renderer.key(host.tree, "PageDown")).toBe(true);
    expect(host.renderer.key(host.tree, "PageDown")).toBe(true);
    expect(slider.getValue()).toBe(90);
  } finally {
    host.dispose();
  }
});

test("marks changed after mount re-lay out the label row and repaint", () => {
  const ui = new Uint8Array(
    readFileSync(new URL(`../../../${CORE_FONT_ASSETS.ui[0].path}`, import.meta.url)),
  );
  const build = () => {
    const root = new Box()
      .flow("column")
      .w(160)
      .h(60)
      .items("start")
      .background(Color.rgb(255, 255, 255));
    const slider = new Slider(0, 0, 100, 1);
    root.children([slider]);
    return { root, sliders: [slider] };
  };
  const host = fixture(build, 160, 60, { ui });
  try {
    const slider = requireFixture(host.sliders[0], "slider");
    host.renderer.draw(host.tree);
    expect(slider.rect().height).toBe(SLIDER_DEFAULTS.height);
    const inkAt = (x: number, y: number) => {
      const snapshot = host.surface.makeImageSnapshot();
      try {
        return Array.from(
          requireFixture(
            snapshot.readPixels(Math.floor(x), Math.floor(y), {
              width: 1,
              height: 1,
              colorType: kit.ColorType.RGBA_8888,
              alphaType: kit.AlphaType.Unpremul,
              colorSpace: kit.ColorSpace.SRGB,
            }),
            "pixel",
          ),
        ).join();
      } finally {
        snapshot.delete();
      }
    };
    const white = "255,255,255,255";
    const markTop = () => {
      const rect = slider.rect();
      const content: Rect = {
        ...rect,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
      };
      const [mark] = sliderMarkGeometry(
        content,
        { min: 0, max: 100 },
        [],
        slider.getMarks(),
        "horizontal",
      );
      const box = sliderMarkBox(
        sliderTrackBand(
          content,
          slider.getMarks().some((m) => m.label),
        ),
        requireFixture(mark, "mark"),
        "horizontal",
      );
      return requireFixture(box, "mark box");
    };
    slider.marks([{ value: 60, label: "60" }]).flush();
    host.renderer.draw(host.tree);
    expect(slider.rect().height).toBe(SLIDER_DEFAULTS.height + sliderLabelRowHeight());
    const labelled = markTop();
    expect(inkAt(labelled.left + 1, labelled.top)).not.toBe(white);
    slider.marks([{ value: 60 }]).flush();
    host.renderer.draw(host.tree);
    expect(slider.rect().height).toBe(SLIDER_DEFAULTS.height);
    const plain = markTop();
    expect(inkAt(plain.left + 1, plain.top)).not.toBe(white);
    slider.marks([]).flush();
    host.renderer.draw(host.tree);
    expect(inkAt(plain.left + 1, plain.top)).toBe(white);
  } finally {
    host.dispose();
  }
});
