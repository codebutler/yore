import { expect, test } from "bun:test";
import { Progress } from "./progress.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";

test("progress has one normalized value and accessible range before mounting", () => {
  const bar = new Progress(75, 100);
  expect(bar.state.semantics).toMatchObject({ valueMin: 0, valueMax: 100, valueNow: 75 });
  bar.control({ max: 50 });
  expect(bar.currentValue()).toBe(50);
  expect(bar.state.semantics.valueNow).toBe(50);
  bar.fraction(0.5);
  expect(bar.currentValue()).toBe(25);
  bar.control({ progress: null });
  expect(bar.isIndeterminate()).toBe(true);
  expect(bar.state.semantics.valueNow).toBeUndefined();
  bar.control({ max: 0, progress: Infinity });
  expect(bar.currentValue()).toBe(0);
  expect(bar.state.semantics.valueMax).toBe(1);
});

test("progress transitions retain normalized state across renderer patches", () => {
  const bar = new Progress();
  const renderer = new RecordingRenderer();
  const mounted = bar.mount(renderer, null);
  try {
    bar.value(150).flush();
    expect(bar.currentValue()).toBe(100);
    expect(bar.isIndeterminate()).toBe(false);
    expect(renderer.batches.flat()).toContainEqual({
      type: "semantics",
      id: bar.id,
      changes: { valueMin: 0, valueMax: 100, valueNow: 100 },
    });
    bar.value(null).flush();
    expect(bar.isIndeterminate()).toBe(true);
    expect(bar.state.control.progress).toBeNull();
  } finally {
    mounted.dispose();
  }
});
