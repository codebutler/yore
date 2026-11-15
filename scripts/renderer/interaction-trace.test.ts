import { required as requirePresent } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { interactionTracePhases, summarizeInteractionTrace } from "./interaction-trace.ts";
import type { SkiaFrameSample } from "../../sdk/platform/renderer/skia-performance.ts";
import type { TraceEvent } from "./browser-trace.ts";

type Capture = Parameters<typeof interactionTracePhases>[0];
function capture(overrides: Partial<Capture> = {}): Capture {
  return {
    schema: "skia-browser-interaction-v1",
    started: 100,
    ended: 200,
    phases: [
      { label: "loading", at: 100 },
      { label: "scrolling", at: 150 },
    ],
    inputs: [
      { type: "wheel", at: 150 },
      { type: "wheel", at: 170 },
      { type: "wheel", at: 190 },
    ],
    longTasks: [{ start: 140, duration: 60 }],
    rendererFrames: [],
    ...overrides,
  };
}

test("phase mapping uses the shared mark, rejects mismatches and skips empty intervals", () => {
  expect(interactionTracePhases(capture(), 1000000, 1100000)).toEqual([
    { label: "loading", started: 100, ended: 150, traceStart: 1000000, traceEnd: 1050000 },
    { label: "scrolling", started: 150, ended: 200, traceStart: 1050000, traceEnd: 1100000 },
  ]);
  expect(() => interactionTracePhases(capture(), 1000000, 1110000)).toThrow("duration");
  for (const phases of [
    [{ label: "early", at: 99 }],
    [{ label: "late", at: 201 }],
    [
      { label: "one", at: 160 },
      { label: "two", at: 150 },
    ],
    [{ label: "bad", at: NaN }],
  ])
    expect(() => interactionTracePhases(capture({ phases }), 1000000, 1100000)).toThrow("ordered");
  expect(() => interactionTracePhases(capture({ ended: Infinity }), 0, 1)).toThrow("interval");
});

test("standalone wheel controls share trace phases without pretending to be Skia draws", () => {
  const phases = summarizeInteractionTrace(
    [],
    1000000,
    1100000,
    capture({
      schema: "canvas-wheel-control-v1",
      inputs: [
        { type: "wheel", at: 140, workDuration: 1.25 },
        { type: "wheel", at: 150, workDuration: 4.5 },
        { type: "wheel", at: 170, workDuration: 5 },
        { type: "wheel", at: 190, workDuration: 4 },
      ],
      controlDraws: [
        { start: 140, duration: 1, offset: 10 },
        { start: 150, duration: 8.5, offset: 20, workDuration: 8.25 },
      ],
    }),
  );
  expect(phases[0].controlDraw).toMatchObject({ count: 1, cpuDraw: { median: 1 } });
  expect(phases[1].controlDraw).toMatchObject({
    count: 1,
    cpuDraw: { median: 8.5 },
    syntheticWork: { median: 8.25 },
  });
  expect(phases[0].controlDraw).not.toHaveProperty("syntheticWork");
  expect(phases[0].controlInputWork).toMatchObject({ count: 1, median: 1.25 });
  expect(phases[1].controlInputWork).toMatchObject({ count: 3, median: 4.5 });
  expect(phases[1].renderer.count).toBe(0);
  expect(phases[1].inputDelivery.wheel.meanRateHz).toBe(50);
});

test("phase summaries keep full-window work separate and attribute input by termination", () => {
  const frame = (
    start: number,
    duration: number,
    kind: "window" | "displayList",
    outcome: string,
  ): SkiaFrameSample => ({
    start,
    duration,
    outcome: "presented",
    roots: 1,
    phases: { compose: { start, duration: duration - 1 } },
    pictures: { [outcome]: 1 },
    pictureRoots: { root: { kind, outcomes: { [outcome]: 1 } } },
  });
  const events: TraceEvent[] = [
    {
      name: "EventLatency",
      ph: "b",
      ts: 1040000,
      pid: 1,
      tid: 1,
      id2: { local: "wheel" },
      args: { event_latency: { event_type: "MOUSE_WHEEL", display_trace_id: "7" } },
    },
    { name: "EventLatency", ph: "e", ts: 1050000, pid: 1, tid: 1, id2: { local: "wheel" } },
  ];
  for (const [id, at] of [
    ["next", 1080000],
    ["late", 1095000],
  ] as const) {
    const common = { name: "EventLatency", pid: 1, tid: 1, id2: { local: id } };
    events.push(
      {
        ...common,
        ph: "b",
        ts: at - 10000,
        args: { event_latency: { event_type: "MOUSE_WHEEL", display_trace_id: id } },
      },
      { ...common, ph: "e", ts: at },
    );
  }
  for (const [index, at] of [1055000, 1080000, 1095000].entries()) {
    const common = {
      name: "PipelineReporter",
      pid: 1,
      tid: 1,
      id2: { local: `frame-${String(index)}` },
    };
    events.push(
      {
        ...common,
        ph: "b",
        ts: at - 1000,
        args: { frame_reporter: { state: "STATE_PRESENTED_ALL", display_trace_id: String(index) } },
      },
      { ...common, ph: "e", ts: at },
    );
  }
  events.sort((a, b) => a.ts - b.ts);
  const result = summarizeInteractionTrace(
    events,
    1000000,
    1100000,
    capture({
      rendererFrames: [
        frame(120, 20, "window", "recorded"),
        frame(150, 10, "window", "direct"),
        frame(160, 2, "displayList", "direct"),
      ],
    }),
  );
  expect(result[0].renderer.count).toBe(1);
  expect(result[0].input.eventLatency).toBeNull();
  expect(result[0].inputs).toEqual([]);
  // Tasks are assigned by start and remain whole, even across the boundary.
  expect(result[0].longTasks).toEqual([{ start: 140, duration: 60 }]);
  expect(result[1].longTasks).toEqual([]);
  expect(result[1].inputs).toHaveLength(3);
  expect(result[0].inputDelivery).toEqual({});
  expect(result[0]).not.toHaveProperty("activeInput");
  expect(result[1].activeInput).toMatchObject({
    started: 150,
    ended: 190,
    durationMs: 40,
    drawCount: 2,
    cpuDrawStartGapsMs: { count: 1, median: 10 },
    displayFeedback: { displayIds: 2, gapsMs: { count: 1, median: 25 } },
    inputPresentationFeedback: {
      MOUSE_WHEEL: { displayIds: 2, gapsMs: { count: 1, median: 30 } },
    },
    incompleteInputEvents: 0,
  });
  // Feedback after the last input belongs to the whole phase, not its active interval.
  expect(result[1].presentation.displayFeedback).toMatchObject({
    displayIds: 3,
    gapsMs: { count: 2, min: 15, max: 25 },
  });
  expect(result[1].inputDelivery.wheel).toMatchObject({
    count: 3,
    meanRateHz: 50,
    gapsMs: { count: 2, median: 20 },
  });
  expect(
    requirePresent(
      requirePresent(result[1].input.eventLatency, "result[1].input.eventLatency").MOUSE_WHEEL
        .presentationLatencyMs,
      "result[1].input.eventLatency!.MOUSE_WHEEL.presentationLatencyMs",
    ).median,
  ).toBe(10);
  expect(
    requirePresent(result[1].input.eventLatency, "result[1].input.eventLatency").MOUSE_WHEEL
      .presentationFeedback,
  ).toMatchObject({
    displayIds: 3,
    gapsMs: { count: 2, min: 15, max: 30 },
  });
  expect(result[1].renderer.withFullWindowPaint).toMatchObject({
    count: 1,
    compose: { median: 9 },
  });
  expect(result[1].renderer.withoutFullWindowPaint).toMatchObject({
    count: 1,
    compose: { median: 1 },
  });
});
