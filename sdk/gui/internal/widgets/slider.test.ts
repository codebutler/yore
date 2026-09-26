import { expect, test } from "bun:test";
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
