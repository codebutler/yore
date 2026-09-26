import { expect, test } from "bun:test";
import { Box } from "./box.ts";
import { Slider } from "./slider.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";

test("slider snapshots contain normalized range values before any renderer exists", () => {
  const slider = new Slider(500, 0, 1000, 25);
  expect(slider.state.control.value).toBe("500");
  slider.value(513);
  expect(slider.state.control.value).toBe("525");
  slider.control({ max: 510 });
  expect(slider.state.control.value).toBe("500");
  slider.control({ min: 0.1, max: 0.3, step: 0.1, value: "0.3" });
  expect(slider.state.control.value).toBe("0.3");
  expect(slider.state.semantics).toMatchObject({ valueNow: 0.3, valueMin: 0.1, valueMax: 0.3 });
  slider.control({ min: 0, max: 2e15, step: 1, value: "1234567890123456" });
  expect(slider.state.control.value).toBe("1234567890123456");
  slider.control({ min: 0, max: 1e-20, step: 1e-22, value: "9.9e-21" });
  expect(slider.state.control.value).toBe("9.9e-21");
});

test("slider input synchronizes state and accessibility before capture handlers", () => {
  const renderer = new RecordingRenderer();
  const slider = new Slider(500, 0, 1000, 25);
  const values: number[] = [];
  slider.onInput((value) => values.push(value));
  let observed: unknown;
  slider.onInputEvent(() => {
    observed = [slider.state.control.value, slider.state.semantics.valueNow];
    return { type: "stop-propagation" };
  }, "capture");
  const mounted = slider.mount(renderer, null);
  try {
    const inputs = renderer.mounts.at(-1)!.inputs;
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
    expect(slider.state.control.value).toBe("550");
    slider.value(600);
    mounted.flush();
    expect(values).toEqual([]);
    expect(slider.state.semantics.valueNow).toBe(600);
  } finally {
    mounted.dispose();
  }
});

test("ordinary sibling reconciliation coalesces without bypassing slider admission", () => {
  const renderer = new RecordingRenderer();
  const slider = new Slider(20);
  const items = new Box();
  const root = new Box().children([slider, items]);
  const mounted = root.mount(renderer, null);
  try {
    mounted.flush();
    const applications = renderer.batches.length;
    for (let i = 0; i < 50; i++) items.child(new Box());
    while (items.childNodes.length) items.childNodes[0].dispose();
    expect(renderer.batches.length).toBe(applications);
    slider.value(35);
    mounted.flush();
    expect(slider.state.control.value).toBe("35");
    expect(renderer.batches.length).toBeGreaterThan(applications);
    const beforeAdmission = renderer.batches.length;
    const added = new Slider(70);
    items.child(added);
    expect(renderer.batches.length).toBeGreaterThan(beforeAdmission);
    const inputs = renderer.mounts.at(-1)!.inputs;
    const operation = inputs.beginSliderOperation(added.id, "assistive");
    inputs.slider({
      type: "slider-native-input",
      id: added.id,
      operation,
      cause: "assistive",
      observedValue: "80",
    });
    expect(added.state.control.value).toBe("80");
  } finally {
    mounted.dispose();
  }
});

test("orientation is declared control state and announced as aria-orientation", () => {
  const horizontal = new Slider(20);
  expect(horizontal.state.control.orientation).toBeUndefined();
  expect(horizontal.state.semantics.orientation).toBeUndefined();

  const renderer = new RecordingRenderer();
  const slider = new Slider(20).vertical();
  expect(slider.state.control.orientation).toBe("vertical");
  expect(slider.state.semantics.orientation).toBe("vertical");
  const mounted = slider.mount(renderer, null);
  try {
    const snapshot = renderer.mounts.at(-1)!.root;
    expect(snapshot.state.control.orientation).toBe("vertical");
    expect(snapshot.state.semantics.orientation).toBe("vertical");
    slider.vertical(false);
    mounted.flush();
    const patches = renderer.batches.at(-1)!;
    expect(patches).toContainEqual(
      expect.objectContaining({
        type: "control",
        id: slider.id,
        changes: expect.objectContaining({ orientation: "horizontal" }),
      }),
    );
    expect(patches).toContainEqual(
      expect.objectContaining({
        type: "semantics",
        id: slider.id,
        changes: expect.objectContaining({ orientation: "horizontal" }),
      }),
    );
    // Standing it up touches neither the range nor the value.
    expect(slider.state.control).toMatchObject({ value: "20", min: 0, max: 100, step: 1 });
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
    const mounted = slider.mount(renderer, null);
    const inputs = renderer.mounts.at(-1)!.inputs;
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
