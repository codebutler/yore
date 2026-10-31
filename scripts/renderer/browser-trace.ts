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
    args?: {
      frame_time_us?: number;
      deadline_us?: number;
      interval_us?: number;
      sequence_number?: string | number;
      source_id?: string | number;
    };
    main_thread_missed_last_deadline?: boolean;
    begin_frame_id?: string | number;
    "deadline mode"?: string;
    "new deadline"?: number;
  };
}

/** Scheduler observations, not a diagnosis of why a deadline was missed.
 * Select by BeginImplFrame event time; unlike presentation selection this
 * includes frames whose presentation falls beyond the end of the capture. */
export function summarizeScheduler(events: TraceEvent[], start: number, end: number) {
  if (!(Number.isFinite(start) && end > start)) throw new Error("Invalid capture interval");
  type Sample = {
    pid: number;
    tid: number;
    sequence: string;
    source: string;
    begin: number;
    frameTime: number;
    intervalMs: number | null;
    deadlineMs: number | null;
    missedLastDeadline: boolean | null;
    deliveryDelayMs: number;
    sendDelaysMs: number[];
    drawOffsetsMs: number[];
    ackOffsetsMs: number[];
    sendAfterAckMs: number[];
    deadlineUpdates: { atMs: number; mode: string; deadlineMs: number | null }[];
  };
  const samples: Sample[] = [];
  const current = new Map<string, Sample>();
  const pendingAck = new Map<string, number>();
  let unmatchedSends = 0;
  let invalidBegins = 0;
  const delta = (value: number | undefined, base: number) =>
    Number.isFinite(value) ? (value! - base) / 1000 : null;
  for (const event of [...events].sort((a, b) => a.ts - b.ts)) {
    const key = `${event.pid}:${event.tid}`;
    const inside = event.ts >= start && event.ts < end;
    if (event.name === "Scheduler::BeginImplFrame") {
      const args = event.args?.args;
      if (!Number.isFinite(args?.frame_time_us) || args?.sequence_number === undefined) {
        current.delete(key);
        if (inside) invalidBegins++;
        continue;
      }
      const sample: Sample = {
        pid: event.pid,
        tid: event.tid,
        sequence: String(args.sequence_number),
        source: String(args.source_id ?? "unknown"),
        begin: event.ts,
        frameTime: args.frame_time_us!,
        intervalMs:
          Number.isFinite(args.interval_us) && args.interval_us! > 0
            ? args.interval_us! / 1000
            : null,
        deadlineMs: delta(args.deadline_us, args.frame_time_us!),
        missedLastDeadline: event.args?.main_thread_missed_last_deadline ?? null,
        deliveryDelayMs: (event.ts - args.frame_time_us!) / 1000,
        sendDelaysMs: [],
        drawOffsetsMs: [],
        ackOffsetsMs: [],
        sendAfterAckMs: [],
        deadlineUpdates: [],
      };
      current.set(key, sample);
      if (inside) samples.push(sample);
    } else if (event.name === "ProxyImpl::ScheduledActionSendBeginMainFrame") {
      const sample = current.get(key);
      // begin_frame_id is the sequence, without its source. Match only the
      // current frame on this scheduler thread to avoid reuse across sources.
      if (sample && String(event.args?.begin_frame_id) === sample.sequence) {
        sample.sendDelaysMs.push((event.ts - sample.frameTime) / 1000);
        const ack = pendingAck.get(key);
        if (ack !== undefined) sample.sendAfterAckMs.push((event.ts - ack) / 1000);
      } else if (inside) unmatchedSends++;
      pendingAck.delete(key);
    } else if (event.name === "ProxyImpl::DidReceiveCompositorFrameAckOnImplThread") {
      // No submitted-frame id is exposed here. Associate by time on the
      // compositor thread, not by the frame that originally submitted it.
      pendingAck.set(key, event.ts);
      const sample = current.get(key);
      if (sample) sample.ackOffsetsMs.push((event.ts - sample.frameTime) / 1000);
    } else if (event.name === "ProxyImpl::ScheduledActionDraw") {
      const sample = current.get(key);
      if (sample) sample.drawOffsetsMs.push((event.ts - sample.frameTime) / 1000);
    } else if (event.name === "Scheduler::ScheduleBeginImplFrameDeadline") {
      const sample = current.get(key);
      const mode = event.args?.["deadline mode"];
      if (sample && mode)
        sample.deadlineUpdates.push({
          atMs: (event.ts - sample.frameTime) / 1000,
          mode,
          deadlineMs: delta(event.args?.["new deadline"], sample.frameTime),
        });
    }
  }
  const stats = (values: number[]) => (values.length ? summarize(values) : null);
  const modes: Record<string, number> = {};
  for (const sample of samples)
    for (const update of sample.deadlineUpdates) modes[update.mode] = (modes[update.mode] ?? 0) + 1;
  const known = samples.filter((sample) => sample.missedLastDeadline !== null);
  return {
    selection: "BeginImplFrame event in the capture interval",
    frames: samples.length,
    invalidBegins,
    unmatchedSends,
    missedLastDeadline: known.filter((sample) => sample.missedLastDeadline).length,
    knownDeadlineStates: known.length,
    framesWithoutMainSend: samples.filter((sample) => !sample.sendDelaysMs.length).length,
    beginFrameDeliveryDelayMs: stats(samples.map((sample) => sample.deliveryDelayMs)),
    intervalMs: stats(
      samples.flatMap((sample) => (sample.intervalMs === null ? [] : [sample.intervalMs])),
    ),
    beginMainFrameSendDelayMs: stats(samples.flatMap((sample) => sample.sendDelaysMs)),
    ackOffsetMs: stats(samples.flatMap((sample) => sample.ackOffsetsMs)),
    sendAfterAckMs: stats(samples.flatMap((sample) => sample.sendAfterAckMs)),
    // Multiple updates per frame are normal. This counts updates, not frames.
    deadlineModeUpdates: modes,
    samples,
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
