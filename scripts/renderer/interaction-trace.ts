import type { finishInteractionCapture } from "./browser-interaction.ts";
import type { SkiaFrameSample } from "../../sdk/platform/renderer/skia-performance.ts";
import {
  summarizeEventLatency,
  summarizePresentation,
  summarizeScheduler,
  type TraceEvent,
} from "./browser-trace.ts";
import { summarize } from "./performance-stats.ts";

type InteractionCapture = ReturnType<typeof finishInteractionCapture>;

/** Map page performance times through the shared capture mark, never the driver
 * clock. Duration agreement catches mismatched artifacts; it is not an identity
 * proof, so callers must supply the capture belonging to this trace. */
export function interactionTracePhases(capture: InteractionCapture, start: number, end: number) {
  if (
    capture.schema !== "skia-browser-interaction-v1" ||
    !Number.isFinite(capture.started) ||
    !Number.isFinite(capture.ended) ||
    capture.ended <= capture.started ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end <= start
  )
    throw new Error("Invalid interaction capture interval");
  // Trace timestamps are integer microseconds; allow 0.1 ms for rounding of
  // the two marks, well below a frame interval. These are the same page clock.
  if (Math.abs(capture.ended - capture.started - (end - start) / 1000) > 0.1)
    throw new Error("Interaction capture duration does not match trace marks");
  let previous = capture.started;
  for (const phase of capture.phases) {
    if (
      !phase.label ||
      !Number.isFinite(phase.at) ||
      phase.at < previous ||
      phase.at > capture.ended
    )
      throw new Error("Interaction phases must be ordered inside the capture interval");
    previous = phase.at;
  }
  const phases = [{ label: "capture", at: capture.started }, ...capture.phases];
  return phases.flatMap((phase, index) => {
    const until = phases[index + 1]?.at ?? capture.ended;
    if (until === phase.at) return [];
    return [
      {
        label: phase.label,
        started: phase.at,
        ended: until,
        traceStart: start + (phase.at - capture.started) * 1000,
        traceEnd: start + (until - capture.started) * 1000,
      },
    ];
  });
}

function frameStats(frames: SkiaFrameSample[]) {
  const compose = frames.flatMap((frame) =>
    frame.phases.compose ? [frame.phases.compose.duration] : [],
  );
  return {
    count: frames.length,
    cpuDraw: frames.length ? summarize(frames.map((frame) => frame.duration)) : null,
    compose: compose.length ? summarize(compose) : null,
  };
}

/** Events must already be sorted once by the CLI. Renderer samples are selected
 * by start; presentation and input reporters by termination, as in the whole
 * capture summaries. Phase totals therefore describe different populations. */
export function summarizeInteractionTrace(
  events: TraceEvent[],
  start: number,
  end: number,
  capture: InteractionCapture,
) {
  return interactionTracePhases(capture, start, end).map((phase) => {
    const inside = (at: number) => at >= phase.started && at < phase.ended;
    const frames = capture.rendererFrames.filter((frame) => inside(frame.start));
    const full: SkiaFrameSample[] = [];
    const other: SkiaFrameSample[] = [];
    for (const frame of frames) {
      const paintsWindow = Object.values(frame.pictureRoots).some(
        (root) =>
          root.kind === "window" &&
          ((root.outcomes.recorded ?? 0) > 0 || (root.outcomes.direct ?? 0) > 0),
      );
      (paintsWindow ? full : other).push(frame);
    }
    return {
      ...phase,
      selection:
        "renderer samples/tasks/inputs starting in phase; trace reporters terminating in phase",
      renderer: {
        ...frameStats(frames),
        // This selects whole desktop frames, not isolated window paint times.
        // Display-list work can occur in either population.
        withFullWindowPaint: frameStats(full),
        withoutFullWindowPaint: frameStats(other),
      },
      inputs: capture.inputs.filter((input) => inside(input.at)),
      longTasks: capture.longTasks.filter((task) => inside(task.start)),
      presentation: summarizePresentation(events, phase.traceStart, phase.traceEnd, true),
      scheduler: summarizeScheduler(events, phase.traceStart, phase.traceEnd, true),
      input: summarizeEventLatency(events, phase.traceStart, phase.traceEnd, true),
    };
  });
}
