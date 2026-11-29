import { required as requirePresent } from "../../sdk/std/testing/required.ts";
// Chromium's forked reporter follows the impl-only frame; the original follows
// the main update until presentation. A begin-frame sequence can span multiple
// display frames. See cc/metrics/compositor_frame_reporter.cc and
// compositor_frame_reporting_controller.cc in chromium/chromium.
import { summarize } from "./performance-stats.ts";

import { z } from "zod";

const reporterSchema = z.looseObject({
  state: z.string().optional(),
  frame_type: z.string().optional(),
  frame_source: z.string().optional(),
  frame_sequence: z.string().optional(),
  display_trace_id: z.string().optional(),
  layer_tree_host_id: z.number().optional(),
  has_high_latency: z.boolean().optional(),
  has_missing_content: z.boolean().optional(),
});
type Reporter = z.infer<typeof reporterSchema>;
const traceEventSchema = z.looseObject({
  name: z.string().optional(),
  cat: z.string().optional(),
  ph: z.string().optional(),
  pid: z.number().optional(),
  tid: z.number().optional(),
  ts: z.number().optional(),
  dur: z.number().optional(),
  id2: z.looseObject({ local: z.string().optional(), global: z.string().optional() }).optional(),
  args: z
    .looseObject({
      name: z.string().optional(),
      frame_reporter: reporterSchema.optional(),
      event_latency: z
        .looseObject({ event_type: z.string().optional(), display_trace_id: z.string().optional() })
        .optional(),
      event: z.looseObject({ type: z.string().optional() }).optional(),
      send_begin_mainframe_to_commit_breakdown: z.record(z.string(), z.number()).optional(),
      args: z
        .looseObject({
          frame_time_us: z.number().optional(),
          deadline_us: z.number().optional(),
          interval_us: z.number().optional(),
          sequence_number: z.union([z.string(), z.number()]).optional(),
          source_id: z.union([z.string(), z.number()]).optional(),
        })
        .optional(),
      main_thread_missed_last_deadline: z.boolean().optional(),
      begin_frame_id: z.union([z.string(), z.number()]).optional(),
      "deadline mode": z.string().optional(),
      "new deadline": z.number().optional(),
    })
    .optional(),
});
/** Chrome metadata and identity-only records need not contain a timed event. */
export type TraceEvent = z.infer<typeof traceEventSchema>;
type TimedTraceEvent = TraceEvent & {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  ts: number;
};
/** Require the fields used by timed summaries only at their consumption boundary. */
export function isTimedTraceEvent(event: TraceEvent): event is TimedTraceEvent {
  return (
    typeof event.name === "string" &&
    typeof event.ph === "string" &&
    typeof event.pid === "number" &&
    typeof event.tid === "number" &&
    typeof event.ts === "number"
  );
}

/** Inclusive complete-event spans clipped to the capture, including work
 * already running at its start. Nested spans intentionally overlap; their
 * sum is not thread utilization or GPU execution time. */
export function summarizeInclusiveThreadSpans(events: TraceEvent[], start: number, end: number) {
  const threads = new Map(
    events
      .filter((event) => event.name === "thread_name")
      .map((event) => [
        `${String(event.pid)}:${String(event.tid)}`,
        event.args?.name ?? String(event.tid),
      ]),
  );
  const groups = new Map<string, number[]>();
  for (const event of events.filter(isTimedTraceEvent)) {
    if (
      event.ph !== "X" ||
      !Number.isFinite(event.dur) ||
      requirePresent(event.dur, "event.dur") < 0
    )
      continue;
    const duration =
      Math.min(end, event.ts + requirePresent(event.dur, "event.dur")) - Math.max(start, event.ts);
    if (duration <= 0) continue;
    const key = `${String(event.pid)}:${String(event.tid)} ${threads.get(`${String(event.pid)}:${String(event.tid)}`) ?? "unknown"} / ${event.name}`;
    let values = groups.get(key);
    if (!values) groups.set(key, (values = []));
    values.push(duration / 1000);
  }
  return [...groups]
    .map(([event, values]) => ({
      event,
      totalMs: values.reduce((sum, value) => sum + value, 0),
      ...summarize(values),
    }))
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, 60);
}

function asyncId(event: TraceEvent): string | null {
  const id =
    event.id2?.global !== undefined
      ? `global:${event.id2.global}`
      : event.id2?.local !== undefined
        ? `${String(event.pid)}:${event.id2.local}`
        : null;
  return id === null ? null : `${event.cat ?? ""}:${id}`;
}
const orderedEvents = (events: TraceEvent[], alreadySorted: boolean) => {
  const timed = events.filter(isTimedTraceEvent);
  return alreadySorted ? timed : timed.sort((a, b) => a.ts - b.ts);
};

/** Scheduler observations, not a diagnosis of why a deadline was missed.
 * Select by BeginImplFrame event time; unlike presentation selection this
 * includes frames whose presentation falls beyond the end of the capture. */
export function summarizeScheduler(
  events: TraceEvent[],
  start: number,
  end: number,
  alreadySorted = false,
) {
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
    Number.isFinite(value) ? (requirePresent(value, "value") - base) / 1000 : null;
  for (const event of orderedEvents(events, alreadySorted)) {
    const key = `${String(event.pid)}:${String(event.tid)}`;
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
        frameTime: requirePresent(args.frame_time_us, "args.frame_time_us"),
        intervalMs:
          Number.isFinite(args.interval_us) &&
          requirePresent(args.interval_us, "args.interval_us") > 0
            ? requirePresent(args.interval_us, "args.interval_us") / 1000
            : null,
        deadlineMs: delta(
          args.deadline_us,
          requirePresent(args.frame_time_us, "args.frame_time_us"),
        ),
        missedLastDeadline: event.args?.main_thread_missed_last_deadline ?? null,
        deliveryDelayMs:
          (event.ts - requirePresent(args.frame_time_us, "args.frame_time_us")) / 1000,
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
  const ids = new Set<bigint>();
  let largeOccurrences = 0;
  const identityFields = new Set([
    "display_trace_id",
    "event_latency_id",
    "surface_frame_trace_id",
  ]);
  const badIds = (field: string) =>
    new Error(
      `Invalid or possibly rounded ${field} (profiler export); capture with agent-browser trace start/stop`,
    );
  const parsed: unknown = JSON.parse(
    source,
    (key: string, value: unknown, context?: { source: string }) => {
      if (
        [
          "display_trace_id",
          "frame_source",
          "frame_sequence",
          "event_latency_id",
          "surface_frame_trace_id",
        ].includes(key)
      ) {
        const text =
          typeof value === "string"
            ? value
            : typeof value === "number"
              ? context?.source
              : undefined;
        if (text === undefined)
          throw new Error(
            "Trace parsing requires lossless JSON source context for numeric frame ids",
          );
        if (identityFields.has(key)) {
          // Both signed and unsigned decimal identities occur in valid exports;
          // -1 is also used for a missing surface frame. Preserve all exactly.
          if (!/^-?\d+$/.test(text)) throw badIds(key);
          const id = BigInt(text);
          ids.add(id);
          if (id > BigInt(Number.MAX_SAFE_INTEGER) || id < -BigInt(Number.MAX_SAFE_INTEGER))
            largeOccurrences++;
        }
        return text;
      }
      return value;
    },
  );
  // The CLI's profiler export has been observed to round these 64-bit ids.
  // Chrome's stream writer preserves them. Reject suspiciously
  // aligned large populations rather than publishing a plausible false join.
  // Count occurrences too: thousands of rounded reports can collapse to only
  // a few distinct ids. This remains a tripwire, not a proof of corruption.
  const tested = [...ids].flatMap((id) => {
    const magnitude = id < 0n ? -id : id;
    const exponent = magnitude.toString(2).length - 53;
    // At least 64 integer values map onto each double in this range.
    return exponent >= 6 ? [{ id, spacing: 1n << BigInt(exponent) }] : [];
  });
  if (
    largeOccurrences >= 8 &&
    tested.length >= 3 &&
    tested.every(({ id, spacing }) => id % spacing === 0n)
  )
    throw badIds("display/input trace ids");
  return z.looseObject({ traceEvents: z.array(traceEventSchema) }).parse(parsed).traceEvents;
}

interface Frame {
  event: TimedTraceEvent;
  reporter: Reporter;
  end: number;
  main?: Record<string, number>;
}

function summarizeFeedback(
  feedback: Map<string, Set<number>>,
  start: number,
  end: number,
  selection: string,
) {
  // Inspect the whole identity group before selecting the interval, including
  // members outside it. A conflicting endpoint must not become a plausible gap.
  const selected = [...feedback.values()].filter((times) =>
    [...times].some((at) => at >= start && at < end),
  );
  const conflictingDisplayIds = selected.filter((times) => times.size !== 1).length;
  const times = [...new Set(selected.flatMap((group) => [...group]))].sort((a, b) => a - b);
  const gaps = times.slice(1).map((at, i) => (at - times[i]) / 1000);
  return {
    selection,
    displayIds: selected.length,
    conflictingDisplayIds,
    coincidentDisplayIds: conflictingDisplayIds ? null : selected.length - times.length,
    gapsMs: conflictingDisplayIds || !gaps.length ? null : summarize(gaps),
  };
}

export function summarizePresentation(
  events: TraceEvent[],
  start: number,
  end: number,
  alreadySorted = false,
) {
  if (!(Number.isFinite(start) && end > start)) throw new Error("Invalid capture interval");
  const open = new Map<string, Omit<Frame, "end">>();
  const completed: Frame[] = [];
  let incomplete = 0;
  for (const event of orderedEvents(events, alreadySorted)) {
    const id = asyncId(event);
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
  const idle = new Set<string>();
  const isAll = (f: Frame) => f.reporter.state === "STATE_PRESENTED_ALL";
  const isPartial = (f: Frame) => f.reporter.state === "STATE_PRESENTED_PARTIAL";
  for (const frame of selected) {
    const r = frame.reporter;
    if (r.state === "STATE_NO_UPDATE_DESIRED" && !r.frame_type)
      idle.add(
        `${String(frame.event.pid)}:${String(r.layer_tree_host_id)}:${String(r.frame_source)}:${String(r.frame_sequence ?? frame.event.ts)}`,
      );
    if (r.state === "STATE_DROPPED" && !r.frame_type) droppedIntervals++;
    if (!isAll(frame) && !isPartial(frame)) continue;
    if (r.display_trace_id === undefined) {
      missingDisplayIds++;
      continue;
    }
    // A display may contain several layer-tree hosts. Keep their update status
    // separate so a second surface cannot masquerade as a late main update.
    const key = `${r.display_trace_id}:${String(frame.event.pid)}:${String(r.layer_tree_host_id ?? "unknown")}`;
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
        if (Number.isFinite(value) && value >= 0 && value < 1e12) values.push(value / 1000);
        else invalidBreakdowns++;
      }
    }
    if (isPartial(frame) && r.frame_type === "FORKED") implLatency.push(duration);
  }
  const states = { allOnly: 0, allAndPartial: 0, partialOnly: 0 };
  let sharedDisplayMainUpdates = 0;
  for (const group of displays.values()) {
    // Presentation feedback can terminate several pending updates together.
    // Sharing a display id alone is not evidence of a lossy trace export.
    sharedDisplayMainUpdates += Math.max(
      0,
      group.filter((f) => isAll(f) && !f.reporter.frame_type && f.main).length - 1,
    );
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
  // Several hosts, main updates and forks can share one display feedback.
  // Check the whole group before interval selection: an inconsistent member
  // just outside the interval must not silently become a plausible cadence.
  const feedback = new Map<string, Set<number>>();
  for (const frame of completed) {
    const id = frame.reporter.display_trace_id;
    if (id === undefined || (!isAll(frame) && !isPartial(frame))) continue;
    const times = feedback.get(id) ?? new Set<number>();
    times.add(frame.end);
    feedback.set(id, times);
  }
  return {
    selection: "reporter termination in the capture interval",
    displayFrames: new Set(
      [...displays.values()].map((group) => group[0].reporter.display_trace_id),
    ).size,
    displayFeedback: summarizeFeedback(
      feedback,
      start,
      end,
      "unique presented-display reporter termination timestamps; not scanout or content identity",
    ),
    surfaceDisplayGroups: displays.size,
    sharedDisplayMainUpdates,
    states,
    droppedIntervals,
    idleIntervals: idle.size,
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

/** Input trace durations use only Chrome's trace clock. A non-presented event
 * can terminate without display feedback, so report those separately. Child
 * stage names are discovered, never inferred from a fixed Chromium version. */
export function summarizeEventLatency(
  events: TraceEvent[],
  start: number,
  end: number,
  alreadySorted = false,
  includeTimeline = false,
) {
  if (!(Number.isFinite(start) && end > start)) throw new Error("Invalid capture interval");
  type Input = {
    begin: TimedTraceEvent;
    end: number;
    stages: Record<string, number[]>;
    pending: Map<string, number[]>;
    incompleteStages: number;
    spans: { name: string; start: number; end: number }[];
  };
  const open = new Map<string, Input>();
  const completed: Input[] = [];
  let incomplete = 0;
  let firstArgs: TraceEvent["args"] | null = null;
  for (const event of orderedEvents(events, alreadySorted)) {
    const id = asyncId(event);
    if (id === null) continue;
    if (event.name === "EventLatency") {
      if (event.ph === "b") {
        firstArgs ??= event.args ?? {};
        if (open.has(id)) incomplete++;
        open.set(id, {
          begin: event,
          end: NaN,
          stages: {},
          pending: new Map(),
          incompleteStages: 0,
          spans: [],
        });
      } else if (event.ph === "e") {
        const input = open.get(id);
        if (input && event.ts >= input.begin.ts) {
          input.end = event.ts;
          input.incompleteStages += [...input.pending.values()].reduce(
            (n, starts) => n + starts.length,
            0,
          );
          completed.push(input);
        } else incomplete++;
        open.delete(id);
      }
      continue;
    }
    const input = open.get(id);
    if (!input || (event.ph !== "b" && event.ph !== "e")) continue;
    const pending = input.pending.get(event.name) ?? [];
    if (event.ph === "b") {
      pending.push(event.ts);
      input.pending.set(event.name, pending);
    } else {
      const began = pending.pop();
      if (began !== undefined && event.ts >= began) {
        (input.stages[event.name] ??= []).push((event.ts - began) / 1000);
        if (includeTimeline) input.spans.push({ name: event.name, start: began, end: event.ts });
      } else input.incompleteStages++;
    }
  }
  incomplete += open.size;
  const selected = completed.filter((input) => input.end >= start && input.end < end);
  if (!selected.length)
    return {
      eventLatency: null,
      reason:
        firstArgs === null
          ? "No EventLatency events: input or trace categories may be absent"
          : "No complete EventLatency event terminated inside the capture interval",
      firstEventArgs: firstArgs,
      incompleteEvents: incomplete,
      presentationStagesSeen: [],
      ...(includeTimeline ? { timeline: [] } : {}),
    };
  const types = new Map<
    string,
    {
      durations: number[];
      presented: number[];
      stages: Map<string, number[]>;
      presentationStages: Map<string, number[]>;
      incompleteStages: number;
    }
  >();
  const names = new Set<string>();
  const feedbackByType = new Map<string, Map<string, Set<number>>>();
  for (const input of completed) {
    const metadata = input.begin.args?.event_latency ?? {};
    if (metadata.display_trace_id === undefined) continue;
    const type = metadata.event_type ?? input.begin.args?.event?.type ?? "unknown";
    let feedback = feedbackByType.get(type);
    if (!feedback) feedbackByType.set(type, (feedback = new Map<string, Set<number>>()));
    const id = metadata.display_trace_id;
    const times = feedback.get(id) ?? new Set<number>();
    times.add(input.end);
    feedback.set(id, times);
  }
  for (const input of selected) {
    const args = input.begin.args ?? {};
    const metadata = args.event_latency ?? {};
    const type = metadata.event_type ?? args.event?.type ?? "unknown";
    let group = types.get(type);
    if (!group)
      types.set(
        type,
        (group = {
          durations: [],
          presented: [],
          stages: new Map(),
          presentationStages: new Map(),
          incompleteStages: 0,
        }),
      );
    const duration = (input.end - input.begin.ts) / 1000;
    group.durations.push(duration);
    const presented = metadata.display_trace_id !== undefined;
    if (presented) group.presented.push(duration);
    group.incompleteStages += input.incompleteStages;
    for (const [name, values] of Object.entries(input.stages)) {
      names.add(name);
      const merged = group.stages.get(name) ?? [];
      merged.push(...values);
      group.stages.set(name, merged);
      if (presented) {
        const presentedValues = group.presentationStages.get(name) ?? [];
        presentedValues.push(...values);
        group.presentationStages.set(name, presentedValues);
      }
    }
  }
  return {
    eventLatency: Object.fromEntries(
      [...types].map(([type, group]) => [
        type,
        {
          count: group.durations.length,
          terminationLatencyMs: summarize(group.durations),
          presentedCount: group.presented.length,
          presentationLatencyMs: group.presented.length ? summarize(group.presented) : null,
          // Excludes resource-only display updates. Multiple input events can
          // share feedback; this still does not prove unique content positions.
          presentationFeedback: summarizeFeedback(
            feedbackByType.get(type) ?? new Map<string, Set<number>>(),
            start,
            end,
            "unique display feedback for this input type; not scanout or content identity",
          ),
          stagesMs: Object.fromEntries(
            [...group.stages].map(([name, values]) => [name, summarize(values)]),
          ),
          // Coalesced or otherwise non-presented inputs can have near-zero main
          // processing spans. Keep those out of the presented-input breakdown.
          presentationStagesMs: Object.fromEntries(
            [...group.presentationStages].map(([name, values]) => [name, summarize(values)]),
          ),
          incompleteStages: group.incompleteStages,
        },
      ]),
    ),
    reason: null,
    firstEventArgs: firstArgs,
    incompleteEvents: incomplete,
    presentationStagesSeen: [...names].sort(),
    // Opt-in absolute trace-clock microseconds preserve the order of stage
    // endpoints. Aggregate quantiles cannot tell an early frame followed by
    // an ordinary one from a delayed frame. Do not join these to driver time,
    // infer content identity, or deduplicate events by their recyclable ids.
    ...(includeTimeline
      ? {
          timeline: selected.map((input) => {
            const metadata = input.begin.args?.event_latency ?? {};
            return {
              type: metadata.event_type ?? input.begin.args?.event?.type ?? "unknown",
              eventId: metadata.event_latency_id ?? null,
              displayId: metadata.display_trace_id ?? null,
              pid: input.begin.pid,
              start: input.begin.ts,
              end: input.end,
              incompleteStages: input.incompleteStages,
              stages: [...input.spans].sort((a, b) => a.start - b.start || a.end - b.end),
            };
          }),
        }
      : {}),
  };
}
