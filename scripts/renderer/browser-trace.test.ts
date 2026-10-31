import { expect, test } from "bun:test";
import { parseBrowserTrace, summarizePresentation, type TraceEvent } from "./browser-trace.ts";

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
