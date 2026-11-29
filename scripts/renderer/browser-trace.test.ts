import { required as requirePresent } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import {
  parseBrowserTrace,
  summarizePresentation,
  summarizeScheduler,
  summarizeEventLatency,
  summarizeInclusiveThreadSpans,
  type TraceEvent,
} from "./browser-trace.ts";

test("inclusive thread spans clip both capture edges and retain nested work", () => {
  const span = (name: string, ts: number, dur: number): TraceEvent => ({
    name,
    ts,
    dur,
    ph: "X",
    pid: 1,
    tid: 2,
  });
  const events: TraceEvent[] = [
    { name: "thread_name", ph: "M", pid: 1, tid: 2, ts: 0, args: { name: "main" } },
    span("enclosing", 0, 4000),
    span("cross-start", 500, 1000),
    span("cross-end", 2500, 1000),
    span("nested", 1500, 500),
    span("before", 0, 1000),
    span("after", 3000, 100),
    span("invalid", 1200, -1),
    span("invalid", 1200, NaN),
    span("zero", 1500, 0),
  ];
  const result = summarizeInclusiveThreadSpans(events, 1000, 3000);
  expect(result.map(({ event, totalMs }) => [event, totalMs])).toEqual([
    ["1:2 main / enclosing", 2],
    ["1:2 main / cross-start", 0.5],
    ["1:2 main / cross-end", 0.5],
    ["1:2 main / nested", 0.5],
  ]);
  expect(result.reduce((sum, group) => sum + group.totalMs, 0)).toBe(3.5);
});

test("lossy profiler-export identities fail before display grouping", () => {
  expect(
    parseBrowserTrace(
      '{"traceEvents":[{"args":{"frame_reporter":{"surface_frame_trace_id":-1}}}]}',
    ),
  ).toHaveLength(1);
  // Raw profiler values: many occurrences collapse onto a few aligned ids.
  const rounded = [-5594062355553525760n, 4710507060686360576n, 4710507060686361600n];
  const repeated = Array.from(
    { length: 9 },
    (_, i) => `{"args":{"event_latency":{"display_trace_id":${String(rounded[i % 3])}}}}`,
  );
  expect(() => parseBrowserTrace(`{"traceEvents":[${repeated.join(",")}]}`)).toThrow(
    "trace start/stop",
  );
  expect(
    requirePresent(
      parseBrowserTrace(
        '{"traceEvents":[{"args":{"event_latency":{"display_trace_id":-3343252412289354617,"event_latency_id":-1617172208273539935}}}]}',
      )[0].args,
      'parseBrowserTrace(\n      \'{"traceEvents":[{"args":{"event_latency":{"display_trace_id":-3343252412289354617,"event_latency_id":-1617172208273539935}}}]}\',\n    )[0].args',
    ).event_latency,
  ).toEqual({
    display_trace_id: "-3343252412289354617",
    event_latency_id: "-1617172208273539935",
  });
  const aligned = Array.from(
    { length: 8 },
    (_, i) =>
      `{"args":{"frame_reporter":{"display_trace_id":${String(1152921504606846976n + BigInt(i) * 256n)}}}}`,
  );
  expect(() => parseBrowserTrace(`{"traceEvents":[${aligned.join(",")}]}`)).toThrow(
    "trace start/stop",
  );
  const exact = '{"args":{"frame_reporter":{"display_trace_id":1152921504606847040}}}';
  expect(parseBrowserTrace(`{"traceEvents":[${[...aligned, exact].join(",")}]}`)).toHaveLength(9);
});

test("EventLatency discovers stages, separates termination from presentation and pairs recycled ids", () => {
  const events = [
    event("EventLatency", "b", 0, "reused", {
      event_latency: { event_type: "KEY_PRESSED", display_trace_id: "7" },
    }),
    event("NewChromiumStage", "b", 10, "reused"),
    event("NewChromiumStage", "e", 20, "reused"),
    event("EventLatency", "e", 40, "reused"),
    event("EventLatency", "b", 50, "reused", { event: { type: "KEY_RELEASED" } }),
    event("UnknownTermination", "b", 51, "reused"),
    event("UnknownTermination", "e", 59, "reused"),
    event("EventLatency", "e", 60, "reused"),
    event("EventLatency", "b", 65, "outside", { event_latency: { event_type: "KEY_PRESSED" } }),
    event("EventLatency", "e", 90, "outside"),
  ].reverse();
  const result = summarizeEventLatency(events, 30, 80);
  expect(result.incompleteEvents).toBe(0);
  expect(requirePresent(result.eventLatency, "result.eventLatency").KEY_PRESSED).toMatchObject({
    count: 1,
    presentedCount: 1,
    presentationLatencyMs: { median: 0.04 },
    incompleteStages: 0,
  });
  expect(requirePresent(result.eventLatency, "result.eventLatency").KEY_RELEASED).toMatchObject({
    count: 1,
    presentedCount: 0,
    presentationLatencyMs: null,
  });
  expect(result.presentationStagesSeen).toEqual(["NewChromiumStage", "UnknownTermination"]);
  expect(result.firstEventArgs).toEqual({
    event_latency: { event_type: "KEY_PRESSED", display_trace_id: "7" },
  });
  expect(summarizeEventLatency([], 0, 10)).toMatchObject({
    eventLatency: null,
    reason: expect.any(String) as unknown,
  });
  expect(summarizeEventLatency(events, 100, 200)).toMatchObject({
    eventLatency: null,
    reason: expect.any(String) as unknown,
  });
});

test("presented input stages exclude coalesced events of the same type", () => {
  const events = [
    event("EventLatency", "b", 0, "input", {
      event_latency: { event_type: "MOUSE_WHEEL", display_trace_id: "7" },
    }),
    event("RendererMainProcessing", "b", 1000, "input"),
    event("RendererMainProcessing", "e", 11000, "input"),
    event("EventLatency", "e", 20000, "input"),
    event("EventLatency", "b", 21000, "input", {
      event_latency: { event_type: "MOUSE_WHEEL" },
    }),
    event("RendererMainProcessing", "b", 22000, "input"),
    event("RendererMainProcessing", "e", 22010, "input"),
    event("CoalescedOnly", "b", 22020, "input"),
    event("CoalescedOnly", "e", 22030, "input"),
    event("EventLatency", "e", 23000, "input"),
  ];
  const group = requirePresent(
    summarizeEventLatency(events.reverse(), 0, 30000).eventLatency,
    "summarizeEventLatency(events.reverse(), 0, 30000).eventLatency",
  ).MOUSE_WHEEL;
  expect(group).toMatchObject({ count: 2, presentedCount: 1 });
  expect(group.stagesMs.RendererMainProcessing).toMatchObject({ count: 2, min: 0.01, max: 10 });
  expect(group.presentationStagesMs.RendererMainProcessing).toMatchObject({ count: 1, median: 10 });
  expect(group.presentationStagesMs.CoalescedOnly).toBeUndefined();
});

test("optional input timelines preserve absolute endpoints, repeated stages and recycled identities", () => {
  const events = [
    event("EventLatency", "b", 100, "reused", {
      event_latency: {
        event_type: "MOUSE_WHEEL",
        event_latency_id: "9007199254740993",
        display_trace_id: "9007199254740995",
      },
    }),
    event("NewStage", "b", 110, "reused"),
    event("NewStage", "b", 120, "reused"),
    event("NewStage", "e", 130, "reused"),
    event("NewStage", "e", 140, "reused"),
    event("Unfinished", "b", 145, "reused"),
    event("EventLatency", "e", 150, "reused"),
    event("EventLatency", "b", 160, "reused", {
      event_latency: { event_type: "MOUSE_WHEEL", event_latency_id: "9007199254740993" },
    }),
    event("CoalescedStage", "b", 161, "reused"),
    event("CoalescedStage", "e", 162, "reused"),
    event("EventLatency", "e", 170, "reused"),
    event("EventLatency", "b", 175, "outside", { event: { type: "KEY_RELEASED" } }),
    event("EventLatency", "e", 200, "outside"),
  ].reverse();
  const ordinary = summarizeEventLatency(events, 145, 190);
  expect(ordinary).not.toHaveProperty("timeline");
  const { timeline, ...summary } = summarizeEventLatency(events, 145, 190, false, true);
  expect(summary).toEqual(ordinary);
  expect(timeline).toEqual([
    {
      type: "MOUSE_WHEEL",
      eventId: "9007199254740993",
      displayId: "9007199254740995",
      pid: 1,
      start: 100,
      end: 150,
      incompleteStages: 1,
      stages: [
        { name: "NewStage", start: 110, end: 140 },
        { name: "NewStage", start: 120, end: 130 },
      ],
    },
    {
      type: "MOUSE_WHEEL",
      eventId: "9007199254740993",
      displayId: null,
      pid: 1,
      start: 160,
      end: 170,
      incompleteStages: 0,
      stages: [{ name: "CoalescedStage", start: 161, end: 162 }],
    },
  ]);
  expect(summarizeEventLatency(events, 201, 220, false, true).timeline).toEqual([]);
  expect(summarizeEventLatency([], 0, 10, false, true).timeline).toEqual([]);
});

test("input feedback excludes unrelated displays and deduplicates shared presentations", () => {
  const input = (id: string, begin: number, end: number, display: string, type = "MOUSE_WHEEL") => [
    event("EventLatency", "b", begin, id, {
      event_latency: { event_type: type, display_trace_id: display },
    }),
    event("EventLatency", "e", end, id),
  ];
  const events = [
    ...input("a", 0, 10000, "1"),
    ...input("b", 1000, 10000, "1"),
    ...input("c", 2000, 10000, "2"),
    ...input("a", 11000, 35000, "3"),
    ...input("key", 12000, 18000, "4", "KEY_PRESSED"),
    ...frame("resource", 15000, 20000, "4", "5"),
  ].reverse();
  const result = summarizeEventLatency(events, 0, 40000);
  expect(requirePresent(result.eventLatency, "result.eventLatency").MOUSE_WHEEL).toMatchObject({
    presentedCount: 4,
    presentationFeedback: {
      displayIds: 3,
      coincidentDisplayIds: 1,
      conflictingDisplayIds: 0,
      gapsMs: { count: 1, min: 25, max: 25 },
    },
  });
  expect(
    requirePresent(result.eventLatency, "result.eventLatency").KEY_PRESSED.presentationFeedback
      .gapsMs,
  ).toBeNull();
  const conflict = summarizeEventLatency(
    [...events, ...input("outside", 36000, 45000, "3")],
    0,
    40000,
  );
  expect(
    requirePresent(conflict.eventLatency, "conflict.eventLatency").MOUSE_WHEEL.presentationFeedback,
  ).toMatchObject({
    displayIds: 3,
    conflictingDisplayIds: 1,
    gapsMs: null,
  });
});

test("idle reporters do not become presented frames or input latency", () => {
  const events = [
    event("PipelineReporter", "b", 0, "idle", {
      frame_reporter: { state: "STATE_NO_UPDATE_DESIRED", frame_sequence: "1" },
    }),
    event("PipelineReporter", "e", 10, "idle"),
  ];
  expect(summarizePresentation(events, 0, 20)).toMatchObject({
    idleIntervals: 1,
    displayFrames: 0,
    mainUpdateLatencyMs: null,
  });
});

test("input pairing isolates categories and reports unfinished children and roots", () => {
  const input = (name: string, ph: string, ts: number, cat = "input") => ({
    ...event(name, ph, ts, "same", { event_latency: { event_type: "MOUSE_WHEEL" } }),
    cat,
  });
  const result = summarizeEventLatency(
    [
      input("EventLatency", "b", 0),
      input("UnfinishedStage", "b", 1),
      input("UnrelatedStage", "e", 2, "other"),
      input("EventLatency", "b", 3, "other"),
      input("EventLatency", "e", 4),
    ],
    0,
    10,
  );
  expect(requirePresent(result.eventLatency, "result.eventLatency").MOUSE_WHEEL).toMatchObject({
    count: 1,
    incompleteStages: 1,
    presentedCount: 0,
  });
  expect(result.incompleteEvents).toBe(1);
  expect(result.presentationStagesSeen).toEqual([]);
});

const event = (name: string, ph: string, ts: number, id: string, args = {}): TraceEvent => ({
  name,
  ph,
  ts,
  pid: 1,
  tid: 2,
  id2: { local: id },
  args,
});
const frame = (
  id: string,
  begin: number,
  end: number,
  sequence: string,
  display: string,
  fork = false,
): TraceEvent[] => [
  event("PipelineReporter", "b", begin, id, {
    frame_reporter: {
      state: fork ? "STATE_PRESENTED_PARTIAL" : "STATE_PRESENTED_ALL",
      ...(fork ? { frame_type: "FORKED" } : {}),
      frame_source: "1",
      frame_sequence: sequence,
      display_trace_id: display,
      layer_tree_host_id: 2,
    },
  }),
  ...(fork
    ? []
    : [
        event("SendBeginMainFrameToCommit", "b", begin + 1, id, {
          send_begin_mainframe_to_commit_breakdown: {
            animate_us: 11000,
            begin_main_sent_to_started_us: 60,
          },
        }),
      ]),
  event("PipelineReporter", "e", end, id),
];

test("trace ids remain distinct beyond JavaScript's exact integer range", () => {
  const events = parseBrowserTrace(
    '{"traceEvents":[{"args":{"frame_reporter":{"display_trace_id":198748251612759405}}},{"args":{"frame_reporter":{"display_trace_id":198748251612759406}}}]}',
  );
  expect(
    events.map(
      (e) =>
        requirePresent(requirePresent(e.args, "e.args").frame_reporter, "e.args!.frame_reporter")
          .display_trace_id,
    ),
  ).toEqual(["198748251612759405", "198748251612759406"]);
  expect(() => parseBrowserTrace("{}")).toThrow("traceEvents");
});

test("forks group by display, recycled async ids pair by time, and warmup uses presentation", () => {
  const events = [
    ...frame("main1", 0, 40, "10", "100"),
    ...frame("recycled", 20, 40, "11", "100", true),
    ...frame("main2", 15, 60, "11", "101"),
    ...frame("recycled", 50, 60, "12", "101", true),
    event("PipelineReporter", "b", 30, "drop", { frame_reporter: { state: "STATE_DROPPED" } }),
    event("PipelineReporter", "e", 45, "drop"),
    event("PipelineReporter", "b", 61, "unfinished", { frame_reporter: {} }),
  ].reverse(); // A trace is not necessarily in chronological order.
  const result = summarizePresentation(events, 30, 70);
  expect(result.displayFrames).toBe(2);
  expect(result.states).toEqual({ allOnly: 0, allAndPartial: 2, partialOnly: 0 });
  expect(
    requirePresent(result.observedMainUpdateLagFrames, "result.observedMainUpdateLagFrames").median,
  ).toBe(1);
  expect(result.observedLateMainUpdates).toBe(2);
  expect(requirePresent(result.animateMs, "result.animateMs").median).toBe(11);
  expect(requirePresent(result.mainScheduleDelayMs, "result.mainScheduleDelayMs").median).toBe(
    0.06,
  );
  expect(result.droppedIntervals).toBe(1);
  expect(result.incompleteReporters).toBe(1);
});

test("missing display ids and wrapped timing fields do not become plausible metrics", () => {
  const events = frame("main", 0, 40, "10", "100");
  requirePresent(
    requirePresent(events[1].args, "events[1].args").send_begin_mainframe_to_commit_breakdown,
    "events[1].args!.send_begin_mainframe_to_commit_breakdown",
  ).begin_main_sent_to_started_us = Number("18446742629376111302");
  events.push(
    event("PipelineReporter", "b", 1, "missing", {
      frame_reporter: { state: "STATE_PRESENTED_ALL" },
    }),
    event("PipelineReporter", "e", 42, "missing"),
  );
  const result = summarizePresentation(events, 0, 50);
  expect(result.mainScheduleDelayMs).toBeNull();
  expect(result.invalidBreakdowns).toBe(1);
  expect(result.missingDisplayIds).toBe(1);
  expect(result.displayFrames).toBe(1);
});

test("presentation feedback may complete multiple main updates on one display", () => {
  const result = summarizePresentation(
    [...frame("first", 0, 40, "10", "100"), ...frame("second", 10, 40, "11", "100")],
    0,
    50,
  );
  expect(result.displayFrames).toBe(1);
  expect(result.sharedDisplayMainUpdates).toBe(1);
  expect(result.incompleteReporters).toBe(0);
});

test("display feedback gaps deduplicate forks, surfaces and simultaneous ids inside the interval", () => {
  const secondHost = frame("host", 1, 40000, "10", "100").map((e) => ({ ...e, pid: 2 }));
  const result = summarizePresentation(
    [
      ...frame("outside", 0, 10000, "9", "99"),
      ...frame("first", 10001, 40000, "10", "100"),
      ...frame("fork", 10002, 40000, "11", "100", true),
      ...secondHost,
      ...frame("second", 40001, 65000, "12", "101"),
      ...frame("coincident", 40002, 65000, "13", "102"),
      ...frame("third", 65001, 73333, "14", "103"),
      ...frame("after", 73334, 80000, "15", "104"),
    ].reverse(),
    20000,
    80000,
  );
  expect(result.displayFrames).toBe(4);
  expect(result.displayFeedback).toMatchObject({
    displayIds: 4,
    conflictingDisplayIds: 0,
    coincidentDisplayIds: 1,
    gapsMs: { count: 2, min: 8.333, max: 25 },
  });
});

test("conflicting feedback timestamps cannot become cadence, including across the interval edge", () => {
  const result = summarizePresentation(
    [
      ...frame("before", 0, 19000, "10", "100"),
      ...frame("inside", 10000, 40000, "11", "100", true),
      ...frame("next", 40001, 65000, "12", "101"),
    ],
    20000,
    80000,
  );
  expect(result.displayFeedback).toMatchObject({
    displayIds: 2,
    conflictingDisplayIds: 1,
    coincidentDisplayIds: null,
    gapsMs: null,
  });
  expect(summarizePresentation([], 0, 1).displayFeedback.gapsMs).toBeNull();
  expect(
    summarizePresentation(frame("only", 0, 40, "10", "100"), 0, 50).displayFeedback.gapsMs,
  ).toBeNull();
  expect(
    requirePresent(
      summarizePresentation(
        [...frame("one", 0, 40, "10", "100"), ...frame("two", 1, 41, "11", "101")],
        0,
        50,
      ).displayFeedback.gapsMs,
      'summarizePresentation(\n      [...frame("one", 0, 40, "10", "100"), ...frame("two", 1, 41, "11", "101")],\n      0,\n      50,\n    ).displayFeedback.gapsMs',
    ).min,
  ).toBe(0.001);
});

test("scheduler samples preserve refresh intervals and pair sends only with the current thread and sequence", () => {
  const begin = (ts: number, seq: number, missed: boolean) =>
    event("Scheduler::BeginImplFrame", "X", ts, "unused", {
      args: {
        frame_time_us: ts - 1000,
        deadline_us: ts + 7333,
        interval_us: 8333,
        sequence_number: seq,
        source_id: 9,
      },
      main_thread_missed_last_deadline: missed,
    });
  const events = [
    begin(1000, 10, true),
    event("ProxyImpl::ScheduledActionSendBeginMainFrame", "X", 2000, "unused", {
      begin_frame_id: 10,
    }),
    event("Scheduler::ScheduleBeginImplFrameDeadline", "X", 2500, "unused", {
      "deadline mode": "REGULAR",
      "new deadline": 7000,
    }),
    event("Scheduler::ScheduleBeginImplFrameDeadline", "X", 3000, "unused", {
      "deadline mode": "IMMEDIATE",
      "new deadline": 3000,
    }),
    event("ProxyImpl::ScheduledActionDraw", "X", 3100, "unused"),
    event("ProxyImpl::DidReceiveCompositorFrameAckOnImplThread", "X", 3200, "unused"),
    begin(9333, 11, false),
    event("ProxyImpl::ScheduledActionSendBeginMainFrame", "X", 9500, "unused", {
      begin_frame_id: 10,
    }),
    {
      ...event("ProxyImpl::ScheduledActionSendBeginMainFrame", "X", 9600, "unused", {
        begin_frame_id: 11,
      }),
      tid: 3,
    },
    begin(17666, 12, false),
    event("ProxyImpl::DidReceiveCompositorFrameAckOnImplThread", "X", 17700, "unused"),
    event("ProxyImpl::ScheduledActionSendBeginMainFrame", "X", 18000, "unused", {
      begin_frame_id: 12,
    }),
  ].reverse();
  const result = summarizeScheduler(events, 1000, 17000);
  expect(result.frames).toBe(2);
  expect(requirePresent(result.intervalMs, "result.intervalMs").median).toBe(8.333);
  expect(result.missedLastDeadline).toBe(1);
  expect(result.knownDeadlineStates).toBe(2);
  expect(result.framesWithoutMainSend).toBe(1);
  expect(result.unmatchedSends).toBe(2);
  expect(
    requirePresent(result.beginMainFrameSendDelayMs, "result.beginMainFrameSendDelayMs").median,
  ).toBe(2);
  expect(
    requirePresent(result.beginFrameDeliveryDelayMs, "result.beginFrameDeliveryDelayMs").median,
  ).toBe(1);
  expect(result.deadlineModeUpdates).toEqual({ REGULAR: 1, IMMEDIATE: 1 });
  expect(result.samples[0].drawOffsetsMs).toEqual([3.1]);
  expect(result.samples[0].ackOffsetsMs).toEqual([3.2]);
  expect(result.sendAfterAckMs).toBeNull();
  expect(result.samples[0].deadlineUpdates[0].deadlineMs).toBe(7);
  expect(() => summarizeScheduler(events, 20, 10)).toThrow("Invalid capture interval");
  const complete = summarizeScheduler(events, 1000, 19000);
  expect(requirePresent(complete.sendAfterAckMs, "complete.sendAfterAckMs").median).toBe(0.3);
});

test("scheduler malformed begins do not inherit a previous frame's identity", () => {
  const events = [
    event("Scheduler::BeginImplFrame", "X", 1, "unused", { args: { sequence_number: 3 } }),
    event("ProxyImpl::ScheduledActionSendBeginMainFrame", "X", 2, "unused", { begin_frame_id: 3 }),
  ];
  const result = summarizeScheduler(events, 0, 3);
  expect(result.frames).toBe(0);
  expect(result.invalidBegins).toBe(1);
  expect(result.unmatchedSends).toBe(1);
  expect(result.intervalMs).toBeNull();
});

test("trace parser preserves untimed metadata and rejects malformed consumed fields", () => {
  const metadata = {
    args: { frame_reporter: { display_trace_id: "7" } },
    annotation: { custom: true },
  };
  expect(parseBrowserTrace(JSON.stringify({ traceEvents: [metadata] }))).toEqual([metadata]);
  expect(() => parseBrowserTrace('{"traceEvents":[{"ts":"bad"}]}')).toThrow();
  expect(() =>
    parseBrowserTrace('{"traceEvents":[{"args":{"frame_reporter":{"has_high_latency":"yes"}}}]}'),
  ).toThrow();
  expect(
    summarizePresentation(parseBrowserTrace(JSON.stringify({ traceEvents: [metadata] })), 0, 10)
      .displayFrames,
  ).toBe(0);
});
