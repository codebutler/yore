import { objectContaining } from "../testing/matchers.test.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Box } from "./box.ts";
import { Slider } from "./slider.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";

test("slider snapshots contain normalized range values before any renderer exists", () => {
  const slider = new Slider(500, 0, 1000, 25);
  expect(widgetKernel(slider).state.control.value).toBe("500");
  slider.value(513);
  expect(widgetKernel(slider).state.control.value).toBe("525");
  slider.control({ max: 510 });
  expect(widgetKernel(slider).state.control.value).toBe("500");
  slider.control({ min: 0.1, max: 0.3, step: 0.1, value: "0.3" });
  expect(widgetKernel(slider).state.control.value).toBe("0.3");
  expect(widgetKernel(slider).state.semantics).toMatchObject({
    valueNow: 0.3,
    valueMin: 0.1,
    valueMax: 0.3,
  });
  slider.control({ min: 0, max: 2e15, step: 1, value: "1234567890123456" });
  expect(widgetKernel(slider).state.control.value).toBe("1234567890123456");
  slider.control({ min: 0, max: 1e-20, step: 1e-22, value: "9.9e-21" });
  expect(widgetKernel(slider).state.control.value).toBe("9.9e-21");
});

test("slider input synchronizes state and accessibility before capture handlers", () => {
  const renderer = new RecordingRenderer();
  const slider = new Slider(500, 0, 1000, 25);
  const values: number[] = [];
  slider.onInput((value) => values.push(value));
  let observed: unknown;
  slider.onInputEvent(() => {
    observed = [
      widgetKernel(slider).state.control.value,
      widgetKernel(slider).state.semantics.valueNow,
    ];
    return { type: "stop-propagation" };
  }, "capture");
  const mounted = widgetKernel(slider).mount(renderer, null);
  try {
    const inputs = requiredFixtureValue(
      renderer.mounts.at(-1),
      "slider input synchronizes state and accessibility before capture handlers requires renderer.mounts.at(-1)",
    ).inputs;
    const operation = inputs.beginSliderOperation(slider.id, "assistive");
    const delivered = inputs.slider({
      type: "slider-native-input",
      id: slider.id,
      operation,
      cause: "assistive",
      observedValue: "550",
    });
    expect(observed).toEqual(["550", 550]);
    expect(delivered.response).toEqual({ type: "stop-propagation" });
    expect(values).toEqual([]);
    expect(renderer.emit({ type: "input", id: slider.id, value: "575" })).toEqual({
      type: "ignored",
    });
    expect(widgetKernel(slider).state.control.value).toBe("550");
    slider.value(600);
    mounted.flush();
    expect(values).toEqual([]);
    expect(widgetKernel(slider).state.semantics.valueNow).toBe(600);
  } finally {
    mounted.dispose();
  }
});

test("ordinary sibling reconciliation coalesces without bypassing slider admission", () => {
  const renderer = new RecordingRenderer();
  const slider = new Slider(20);
  const items = new Box();
  const root = new Box().children([slider, items]);
  const mounted = widgetKernel(root).mount(renderer, null);
  try {
    mounted.flush();
    const applications = renderer.batches.length;
    for (let i = 0; i < 50; i++) items.child(new Box());
    while (items.childNodes.length) items.childNodes[0].dispose();
    expect(renderer.batches.length).toBe(applications);
    slider.value(35);
    mounted.flush();
    expect(widgetKernel(slider).state.control.value).toBe("35");
    expect(renderer.batches.length).toBeGreaterThan(applications);
    const beforeAdmission = renderer.batches.length;
    const added = new Slider(70);
    items.child(added);
    expect(renderer.batches.length).toBeGreaterThan(beforeAdmission);
    const inputs = requiredFixtureValue(
      renderer.mounts.at(-1),
      "ordinary sibling reconciliation coalesces without bypassing slider admission requires renderer.mounts.at(-1)",
    ).inputs;
    const operation = inputs.beginSliderOperation(added.id, "assistive");
    inputs.slider({
      type: "slider-native-input",
      id: added.id,
      operation,
      cause: "assistive",
      observedValue: "80",
    });
    expect(widgetKernel(added).state.control.value).toBe("80");
  } finally {
    mounted.dispose();
  }
});

test("orientation is declared control state and announced as aria-orientation", () => {
  const horizontal = new Slider(20);
  expect(widgetKernel(horizontal).state.control.orientation).toBeUndefined();
  expect(widgetKernel(horizontal).state.semantics.orientation).toBeUndefined();

  const renderer = new RecordingRenderer();
  const slider = new Slider(20).vertical();
  expect(widgetKernel(slider).state.control.orientation).toBe("vertical");
  expect(widgetKernel(slider).state.semantics.orientation).toBe("vertical");
  const mounted = widgetKernel(slider).mount(renderer, null);
  try {
    const snapshot = requiredFixtureValue(
      renderer.mounts.at(-1),
      "orientation is declared control state and announced as aria-orientation requires renderer.mounts.at(-1)",
    ).root;
    expect(snapshot.state.control.orientation).toBe("vertical");
    expect(snapshot.state.semantics.orientation).toBe("vertical");
    slider.vertical(false);
    mounted.flush();
    const patches = requiredFixtureValue(
      renderer.batches.at(-1),
      "orientation is declared control state and announced as aria-orientation requires renderer.batches.at(-1)",
    );
    expect(patches).toContainEqual(
      objectContaining({
        type: "control",
        id: slider.id,
        changes: objectContaining({ orientation: "horizontal" }),
      }),
    );
    expect(patches).toContainEqual(
      objectContaining({
        type: "semantics",
        id: slider.id,
        changes: objectContaining({ orientation: "horizontal" }),
      }),
    );
    // Standing it up touches neither the range nor the value.
    expect(widgetKernel(slider).state.control).toMatchObject({
      value: "20",
      min: 0,
      max: 100,
      step: 1,
    });
  } finally {
    mounted.dispose();
  }
});

test("a vertical slider's keys mean the same as a horizontal one's", () => {
  const run = (vertical: boolean) => {
    const renderer = new RecordingRenderer();
    const slider = new Slider(50).vertical(vertical);
    const changes: string[] = [];
    slider.onChangeEvent((event) => {
      changes.push(event.value);
    });
    const mounted = widgetKernel(slider).mount(renderer, null);
    const inputs = requiredFixtureValue(
      renderer.mounts.at(-1),
      "a vertical slider's keys mean the same as a horizontal one's requires renderer.mounts.at(-1)",
    ).inputs;
    inputs.observeFocus({ id: slider.id, focused: true });
    const press = (key: string) => {
      for (const kind of ["down", "up"] as const)
        inputs.key({
          kind,
          key,
          code: key,
          keyCode: 0,
          location: 0,
          repeat: false,
          shift: false,
          alt: false,
          ctrl: false,
          meta: false,
          inText: false,
          composing: false,
          preventDefault() {},
          consume() {},
        });
    };
    for (const key of [
      "ArrowUp",
      "ArrowRight",
      "ArrowDown",
      "ArrowLeft",
      "ArrowLeft",
      "PageUp",
      "PageDown",
      "PageDown",
      "End",
      "Home",
    ])
      press(key);
    slider.control({ enabled: false });
    mounted.flush();
    press("End");
    mounted.dispose();
    return changes;
  };
  const vertical = run(true);
  expect(vertical).toEqual(["51", "52", "51", "50", "49", "59", "49", "39", "100", "0"]);
  expect(vertical).toEqual(run(false));
});

test("an invalid scale throws naming the gap", () => {
  expect(() =>
    new Slider(0, 0, 10).valueScale([
      { from: 0, to: 4, share: 1 },
      { from: 5, to: 10, share: 1 },
    ]),
  ).toThrow(/^Slider\.valueScale: .*contiguous/);
  expect(() => new Slider(0, 0, 10).valueScale([{ from: 0, to: 9, share: 1 }])).toThrow(
    /Slider\.valueScale: .*maximum/,
  );
  expect(new Slider(0, 0, 10).valueScale([]).getValueScale()).toEqual([]);
});

test("a range change that leaves the scale unmatched throws at the setter and changes nothing", () => {
  const slider = new Slider(5, 0, 10).valueScale([
    { from: 0, to: 4, share: 1 },
    { from: 4, to: 10, share: 1 },
  ]);
  expect(() => slider.max(20)).toThrow(/^Slider\.valueScale: .*maximum 20/);
  expect(() => slider.min(-1)).toThrow(/^Slider\.valueScale: .*minimum -1/);
  expect(slider.getMin()).toBe(0);
  expect(slider.getMax()).toBe(10);
  // A change the scale still fits, and the documented way to move the range.
  expect(slider.max(10).getMax()).toBe(10);
  slider
    .valueScale([])
    .max(20)
    .valueScale([
      { from: 0, to: 4, share: 1 },
      { from: 4, to: 20, share: 1 },
    ]);
  expect(slider.getMax()).toBe(20);
  expect(slider.getValueScale()).toHaveLength(2);
});

test("labels are refused on a vertical slider, either order", () => {
  expect(() => new Slider(0).vertical().marks([{ value: 5, label: "5" }])).toThrow(/vertical/);
  expect(() => new Slider(0).marks([{ value: 5, label: "5" }]).vertical()).toThrow(/vertical/);
  expect(
    new Slider(0)
      .vertical()
      .marks([{ value: 5 }])
      .getMarks(),
  ).toEqual([{ value: 5 }]);
});

test("marks and scale reach the renderer as control state", () => {
  const renderer = new RecordingRenderer();
  const scale = [
    { from: 0, to: 20, share: 1 },
    { from: 20, to: 100, share: 1 },
  ];
  const slider = new Slider(50).valueScale(scale).marks([{ value: 20, tone: "hollow" }]);
  expect(widgetKernel(slider).state.control.marks).toEqual([{ value: 20, tone: "hollow" }]);
  const mounted = widgetKernel(slider).mount(renderer, null);
  try {
    const snapshot = requiredFixtureValue(
      renderer.mounts.at(-1),
      "marks and scale reach the renderer requires renderer.mounts.at(-1)",
    ).root;
    expect(snapshot.state.control.scale).toEqual(scale);
    expect(snapshot.state.control.marks).toEqual([{ value: 20, tone: "hollow" }]);
    slider.marks([{ value: 40, label: "forty", pageStop: false }]);
    mounted.flush();
    const patches = requiredFixtureValue(
      renderer.batches.at(-1),
      "marks and scale reach the renderer requires renderer.batches.at(-1)",
    );
    expect(patches).toContainEqual(
      objectContaining({
        type: "control",
        id: slider.id,
        changes: objectContaining({ marks: [{ value: 40, label: "forty", pageStop: false }] }),
      }),
    );
  } finally {
    mounted.dispose();
  }
});

test("onChange reports a settled value as a number; value() reports none", () => {
  const renderer = new RecordingRenderer();
  const slider = new Slider(1992, 1790, 2025, 1);
  const settled: number[] = [];
  const causes: string[] = [];
  const moved: number[] = [];
  slider
    .onChange((v, cause) => {
      settled.push(v);
      causes.push(cause);
    })
    .onInput((v) => {
      moved.push(v);
    });
  const mounted = widgetKernel(slider).mount(renderer, null);
  const inputs = requiredFixtureValue(
    renderer.mounts.at(-1),
    "onChange requires renderer.mounts.at(-1)",
  ).inputs;
  slider.value(2000);
  mounted.flush();
  expect(settled).toEqual([]);
  inputs.observeFocus({ id: slider.id, focused: true });
  for (const kind of ["down", "up"] as const)
    inputs.key({
      kind,
      key: "ArrowRight",
      code: "ArrowRight",
      keyCode: 0,
      location: 0,
      repeat: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
  expect(settled).toEqual([2001]);
  // A key settled it (a drag reports "pointer").
  expect(causes).toEqual(["key"]);
  mounted.dispose();
});

test("a held key moves the value live and settles once, on release", () => {
  const renderer = new RecordingRenderer();
  const slider = new Slider(1992, 1790, 2025, 1);
  const settled: number[] = [];
  const moved: number[] = [];
  slider
    .onChange((v) => {
      settled.push(v);
    })
    .onInput((v) => {
      moved.push(v);
    });
  const mounted = widgetKernel(slider).mount(renderer, null);
  const inputs = requiredFixtureValue(
    renderer.mounts.at(-1),
    "a held key requires renderer.mounts.at(-1)",
  ).inputs;
  inputs.observeFocus({ id: slider.id, focused: true });
  const key = (kind: "down" | "up", repeat: boolean, name = "ArrowRight") =>
    inputs.key({
      kind,
      key: name,
      code: name,
      keyCode: 0,
      location: 0,
      repeat,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
  // The first press settles at once, like a tap.
  key("down", false);
  expect(settled).toEqual([1993]);
  // Its repeats move the value live and settle nothing...
  for (let i = 0; i < 5; i++) key("down", true);
  expect(moved).toEqual([1993, 1994, 1995, 1996, 1997, 1998]);
  expect(settled).toEqual([1993]);
  // ...until the key is released: one change for the whole hold.
  key("up", false);
  expect(settled).toEqual([1993, 1998]);
  expect(widgetKernel(slider).state.control.value).toBe("1998");
  // A hold at the end of the range that moves nothing settles nothing.
  key("down", false, "End");
  key("up", false, "End");
  key("down", false, "ArrowRight");
  key("down", true, "ArrowRight");
  key("down", true, "ArrowRight");
  key("up", false, "ArrowRight");
  expect(settled).toEqual([1993, 1998, 2025]);
  mounted.dispose();
});

const NATIVE_SLIDER_KEYS = {
  keyboardDelivery: "direct",
  tabExecutor: "shared",
  pressFocusExecutor: "shared",
  buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
  checkExecutor: {
    checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
    radio: { pointer: "shared", key: "shared", programmatic: "shared", arrows: "shared" },
  },
  sliderExecutor: { pointer: "shared", key: "native-peer" },
  editingExecutor: "shared",
  scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
} as const;

/** A focused year slider on a recording renderer, with its changes. */
function heldKeyFixture(renderer = new RecordingRenderer()) {
  const slider = new Slider(1992, 1790, 2025, 1);
  const settled: number[] = [];
  slider.onChange((v) => {
    settled.push(v);
  });
  const mounted = widgetKernel(slider).mount(renderer, null);
  const inputs = requiredFixtureValue(renderer.mounts.at(-1), "held-key fixture mount").inputs;
  inputs.observeFocus({ id: slider.id, focused: true });
  const key = (kind: "down" | "up", repeat: boolean, name = "ArrowRight") =>
    inputs.key({
      kind,
      key: name,
      code: name,
      keyCode: 0,
      location: 0,
      repeat,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: false,
      composing: false,
      preventDefault() {},
      consume() {},
    });
  return { slider, settled, mounted, inputs, key, renderer };
}

test("a hold cut off by focus loss settles once, with the held value", () => {
  const { slider, settled, mounted, inputs, key } = heldKeyFixture();
  key("down", false);
  for (let i = 0; i < 4; i++) key("down", true);
  expect(settled).toEqual([1993]);
  inputs.observeFocus({ id: slider.id, focused: false });
  expect(settled).toEqual([1993, 1997]);
  // The key-up that follows elsewhere settles nothing more.
  key("up", false);
  expect(settled).toEqual([1993, 1997]);
  expect(widgetKernel(slider).state.control.value).toBe("1997");
  mounted.dispose();
});

test("a hold cut off by disabling settles once, with the held value", () => {
  const { slider, settled, mounted, key } = heldKeyFixture();
  key("down", false);
  key("down", true);
  key("down", true);
  slider.enabled(false);
  mounted.flush();
  expect(settled).toEqual([1993, 1995]);
  mounted.dispose();
});

test("a hold whose key-up was lost settles before the next press", () => {
  const { settled, mounted, key } = heldKeyFixture();
  key("down", false);
  key("down", true);
  key("down", true);
  // No key-up (a window blur ate it). The next press settles the hold first.
  key("down", false);
  expect(settled).toEqual([1993, 1995, 1996]);
  key("up", false);
  expect(settled).toEqual([1993, 1995, 1996]);
  mounted.dispose();
});

test("on a native-peer slider a hold ends the first press's correlation and a later tap gets its own", () => {
  const renderer = new RecordingRenderer(NATIVE_SLIDER_KEYS);
  const { settled, mounted, key } = heldKeyFixture(renderer);
  const phases = () => renderer.preparedSliderKeys.map((k) => `${k.phase}:${String(k.operation)}`);
  key("down", false);
  const [first] = renderer.preparedSliderKeys;
  const firstOp = requiredFixtureValue(first, "first press correlation").operation;
  // The hold takes over: the first press's native correlation is ended.
  key("down", true);
  key("down", true);
  expect(phases()).toEqual([`down:${String(firstOp)}`, `up:${String(firstOp)}`]);
  // (The recording renderer's native peer moves nothing; the repeats do.)
  expect(settled).toEqual([]);
  // Its key-up is lost; a tap settles the hold, then runs natively.
  key("down", false);
  expect(settled).toEqual([1994]);
  const tap = requiredFixtureValue(renderer.preparedSliderKeys.at(-1), "tap correlation");
  expect(tap.phase).toBe("down");
  key("up", false);
  expect(phases().at(-1)).toBe(`up:${String(tap.operation)}`);
  mounted.dispose();
});
