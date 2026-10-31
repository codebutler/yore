import { expect, test } from "bun:test";
import {
  parseBrowserTrace,
  summarizePresentation,
  summarizeScheduler,
  type TraceEvent,
} from "./browser-trace.ts";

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
  expect(events.map((e) => e.args!.frame_reporter!.display_trace_id)).toEqual([
    "198748251612759405",
    "198748251612759406",
  ]);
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
  expect(result.observedMainUpdateLagFrames!.median).toBe(1);
  expect(result.observedLateMainUpdates).toBe(2);
  expect(result.animateMs!.median).toBe(11);
  expect(result.mainScheduleDelayMs!.median).toBe(0.06);
  expect(result.droppedIntervals).toBe(1);
  expect(result.incompleteReporters).toBe(1);
});

test("missing display ids and wrapped timing fields do not become plausible metrics", () => {
  const events = frame("main", 0, 40, "10", "100");
  events[1]!.args!.send_begin_mainframe_to_commit_breakdown!.begin_main_sent_to_started_us =
    Number("18446742629376111302");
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
  expect(result.intervalMs!.median).toBe(8.333);
  expect(result.missedLastDeadline).toBe(1);
  expect(result.knownDeadlineStates).toBe(2);
  expect(result.framesWithoutMainSend).toBe(1);
  expect(result.unmatchedSends).toBe(2);
  expect(result.beginMainFrameSendDelayMs!.median).toBe(2);
  expect(result.beginFrameDeliveryDelayMs!.median).toBe(1);
  expect(result.deadlineModeUpdates).toEqual({ REGULAR: 1, IMMEDIATE: 1 });
  expect(result.samples[0]!.drawOffsetsMs).toEqual([3.1]);
  expect(result.samples[0]!.ackOffsetsMs).toEqual([3.2]);
  expect(result.sendAfterAckMs).toBeNull();
  expect(result.samples[0]!.deadlineUpdates[0]!.deadlineMs).toBe(7);
  expect(() => summarizeScheduler(events, 20, 10)).toThrow("Invalid capture interval");
  const complete = summarizeScheduler(events, 1000, 19000);
  expect(complete.sendAfterAckMs!.median).toBe(0.3);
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
