// Chromium's forked reporter follows the impl-only frame; the original follows
// the main update until presentation. A begin-frame sequence can span multiple
// display frames. See cc/metrics/compositor_frame_reporter.cc and
// compositor_frame_reporting_controller.cc in chromium/chromium.
import { summarize } from "./performance-stats.ts";

interface Reporter {
  state?: string;
  frame_type?: string;
  frame_source?: string;
  frame_sequence?: string;
  display_trace_id?: string;
  layer_tree_host_id?: number;
  has_high_latency?: boolean;
  has_missing_content?: boolean;
}
export interface TraceEvent {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  ts: number;
  dur?: number;
  id2?: { local?: string; global?: string };
  args?: {
    name?: string;
    frame_reporter?: Reporter;
    send_begin_mainframe_to_commit_breakdown?: Record<string, number>;
  };
}

export function parseBrowserTrace(source: string): TraceEvent[] {
  // Trace ids are 64-bit integers. Ordinary JSON.parse merges adjacent display
  // ids above 2^53, producing plausible but incorrect frame counts.
  const parsed = JSON.parse(source, (key, value, context) => {
    if (["display_trace_id", "frame_source", "frame_sequence"].includes(key)) {
      if (typeof value === "string") return value;
      if (typeof value === "number" && context?.source) return context.source;
      throw new Error("Trace parsing requires lossless JSON source context for numeric frame ids");
    }
    return value;
  });
  if (!Array.isArray(parsed.traceEvents)) throw new Error("Expected Chrome traceEvents");
  return parsed.traceEvents;
}

interface Frame {
  event: TraceEvent;
  reporter: Reporter;
  end: number;
  main?: Record<string, number>;
}

export function summarizePresentation(events: TraceEvent[], start: number, end: number) {
  if (!(Number.isFinite(start) && end > start)) throw new Error("Invalid capture interval");
  const open = new Map<string, Omit<Frame, "end">>();
  const completed: Frame[] = [];
  let incomplete = 0;
  for (const event of [...events].sort((a, b) => a.ts - b.ts)) {
    const id =
      event.id2?.global !== undefined
        ? `global:${event.id2.global}`
        : event.id2?.local !== undefined
          ? `${event.pid}:${event.id2.local}`
          : null;
    if (id === null) continue;
    if (event.name === "PipelineReporter") {
      if (event.ph === "b" && event.args?.frame_reporter) {
        if (open.has(id)) incomplete++;
        open.set(id, { event, reporter: event.args.frame_reporter });
      } else if (event.ph === "e") {
        const frame = open.get(id);
        if (frame && event.ts >= frame.event.ts) completed.push({ ...frame, end: event.ts });
        else incomplete++;
        open.delete(id);
      }
    } else if (event.name === "SendBeginMainFrameToCommit" && event.ph === "b") {
      const frame = open.get(id);
      if (frame) frame.main = event.args?.send_begin_mainframe_to_commit_breakdown;
    }
  }
  incomplete += open.size;
  // Select by presentation/termination time, not submission time. Keep every
  // reporter for a selected display id, even if its begin preceded the capture.
  const selected = completed.filter((frame) => frame.end >= start && frame.end < end);
  const displays = new Map<string, Frame[]>();
  let droppedIntervals = 0;
  let missingDisplayIds = 0;
  const mainLatency: number[] = [],
    implLatency: number[] = [];
  const animate: number[] = [],
    schedule: number[] = [],
    lag: number[] = [];
  let invalidBreakdowns = 0;
  const isAll = (f: Frame) => f.reporter.state === "STATE_PRESENTED_ALL";
  const isPartial = (f: Frame) => f.reporter.state === "STATE_PRESENTED_PARTIAL";
  for (const frame of selected) {
    const r = frame.reporter;
    if (r.state === "STATE_DROPPED" && !r.frame_type) droppedIntervals++;
    if (!isAll(frame) && !isPartial(frame)) continue;
    if (r.display_trace_id === undefined) {
      missingDisplayIds++;
      continue;
    }
    // A display may contain several layer-tree hosts. Keep their update status
    // separate so a second surface cannot masquerade as a late main update.
    const key = `${r.display_trace_id}:${frame.event.pid}:${r.layer_tree_host_id ?? "unknown"}`;
    const group = displays.get(key) ?? [];
    group.push(frame);
    displays.set(key, group);
    const duration = (frame.end - frame.event.ts) / 1000;
    if (isAll(frame) && frame.main && !r.frame_type) {
      mainLatency.push(duration);
      for (const [field, values] of [
        ["animate_us", animate],
        ["begin_main_sent_to_started_us", schedule],
      ] as const) {
        const value = frame.main[field];
        // Chromium can serialize a negative TimeDelta as a wrapped uint64.
        if (Number.isFinite(value) && value! >= 0 && value! < 1e12) values.push(value! / 1000);
        else invalidBreakdowns++;
      }
    }
    if (isPartial(frame) && r.frame_type === "FORKED") implLatency.push(duration);
  }
  const states = { allOnly: 0, allAndPartial: 0, partialOnly: 0 };
  for (const group of displays.values()) {
    const all = group.some(isAll),
      partial = group.some(isPartial);
    states[all && partial ? "allAndPartial" : all ? "allOnly" : "partialOnly"]++;
    for (const frame of group) {
      const r = frame.reporter;
      if (!isAll(frame) || !frame.main || r.frame_type || r.frame_sequence === undefined) continue;
      const own = BigInt(r.frame_sequence);
      let newest = own;
      for (const other of group) {
        if (
          other.reporter.frame_source !== r.frame_source ||
          other.reporter.frame_sequence === undefined
        )
          continue;
        const sequence = BigInt(other.reporter.frame_sequence);
        if (sequence > newest) newest = sequence;
      }
      const difference = newest - own;
      if (difference <= BigInt(Number.MAX_SAFE_INTEGER)) lag.push(Number(difference));
    }
  }
  const stats = (values: number[]) => (values.length ? summarize(values) : null);
  return {
    selection: "reporter termination in the capture interval",
    displayFrames: new Set(
      [...displays.values()].map((group) => group[0]!.reporter.display_trace_id),
    ).size,
    surfaceDisplayGroups: displays.size,
    states,
    droppedIntervals,
    missingDisplayIds,
    incompleteReporters: incomplete,
    invalidBreakdowns,
    mainUpdateLatencyMs: stats(mainLatency),
    implOnlyLatencyMs: stats(implLatency),
    animateMs: stats(animate),
    mainScheduleDelayMs: stats(schedule),
    // A lower bound inferred from sequences sharing a display id. An all-only
    // group cannot establish that no newer update was missed.
    observedMainUpdateLagFrames: stats(lag),
    observedLateMainUpdates: lag.filter((frames) => frames > 0).length,
  };
}
