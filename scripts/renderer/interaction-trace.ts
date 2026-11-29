import { z } from "zod";
import { required as requirePresent } from "../../sdk/std/testing/required.ts";
import type { finishInteractionCapture } from "./browser-interaction.ts";
import type { SkiaFrameSample } from "../../sdk/platform/renderer/skia-performance.ts";
import {
  summarizeEventLatency,
  summarizePresentation,
  summarizeScheduler,
  type TraceEvent,
} from "./browser-trace.ts";
import { summarize } from "./performance-stats.ts";

type InteractionCapture = Pick<
  ReturnType<typeof finishInteractionCapture>,
  "schema" | "started" | "ended" | "phases" | "longTasks" | "rendererFrames"
> & {
  inputs: (ReturnType<typeof finishInteractionCapture>["inputs"][number] & {
    workDuration?: number;
  })[];
  controlDraws?: { start: number; duration: number; offset: number; workDuration?: number }[];
};

const phaseSchema = z.looseObject({ start: z.number(), duration: z.number() });
const interactionCaptureSchema = z.looseObject({
  schema: z.string(),
  started: z.number(),
  ended: z.number(),
  phases: z.array(z.looseObject({ label: z.string(), at: z.number() })),
  longTasks: z.array(phaseSchema),
  inputs: z.array(
    z.looseObject({
      type: z.string(),
      at: z.number(),
      key: z.string().optional(),
      code: z.string().optional(),
      workDuration: z.number().optional(),
    }),
  ),
  rendererFrames: z.array(
    z.looseObject({
      start: z.number(),
      duration: z.number(),
      roots: z.number(),
      outcome: z.enum(["presented", "skipped", "error"]),
      phases: z.partialRecord(
        z.enum([
          "observe",
          "compose",
          "patch",
          "submit",
          "acquire",
          "effects",
          "post",
          "present",
          "cursor",
        ]),
        phaseSchema,
      ),
      pictures: z.record(z.string(), z.number()),
      pictureRoots: z.record(
        z.string(),
        z.looseObject({
          kind: z.enum(["window", "displayList"]),
          outcomes: z.record(z.string(), z.number()),
        }),
      ),
    }),
  ),
  controlDraws: z
    .array(
      z.looseObject({
        start: z.number(),
        duration: z.number(),
        offset: z.number(),
        workDuration: z.number().optional(),
      }),
    )
    .optional(),
});
/** Validate exported capture JSON before matching it to a Chrome trace interval. */
export function parseInteractionCapture(value: unknown): InteractionCapture {
  return interactionCaptureSchema.parse(value);
}

/** Map page performance times through the shared capture mark, never the driver
 * clock. Duration agreement catches mismatched artifacts; it is not an identity
 * proof, so callers must supply the capture belonging to this trace. */
export function interactionTracePhases(capture: InteractionCapture, start: number, end: number) {
  if (
    !["skia-browser-interaction-v1", "canvas-wheel-control-v1"].includes(capture.schema) ||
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
    const until = phases.at(index + 1)?.at ?? capture.ended;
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
    const inputs = capture.inputs.filter((input) => inside(input.at));
    const controlDraws = capture.controlDraws?.filter((draw) => inside(draw.start));
    const controlWork = controlDraws?.flatMap((draw) =>
      draw.workDuration === undefined ? [] : [draw.workDuration],
    );
    const inputWork = inputs.flatMap((input) =>
      input.workDuration === undefined ? [] : [input.workDuration],
    );
    // Whole phases include a deliberate settle wait. Measure sustained update
    // cadence only between the first and last delivered inputs; this has a
    // presentation-latency edge bias and is not an input-to-frame identity join.
    const inputStart = inputs.at(0)?.at;
    const inputEnd = inputs.at(-1)?.at;
    let activeInput;
    if (inputStart !== undefined && inputEnd !== undefined && inputEnd > inputStart) {
      const activeFrames = (controlDraws ?? frames).filter(
        (frame) => frame.start >= inputStart && frame.start < inputEnd,
      );
      const gaps = activeFrames.slice(1).map((frame, i) => frame.start - activeFrames[i].start);
      const presentation = summarizePresentation(
        events,
        start + (inputStart - capture.started) * 1000,
        start + (inputEnd - capture.started) * 1000,
        true,
      );
      const inputFeedback = summarizeEventLatency(
        events,
        start + (inputStart - capture.started) * 1000,
        start + (inputEnd - capture.started) * 1000,
        true,
      );
      activeInput = {
        started: inputStart,
        ended: inputEnd,
        durationMs: inputEnd - inputStart,
        selection: "first to last delivered input; draw starts and reporter terminations",
        drawCount: activeFrames.length,
        cpuDrawStartGapsMs: gaps.length ? summarize(gaps) : null,
        displayFrames: presentation.displayFrames,
        displayFrameRateHz: (presentation.displayFrames * 1000) / (inputEnd - inputStart),
        displayFeedback: presentation.displayFeedback,
        inputPresentationFeedback: inputFeedback.eventLatency
          ? Object.fromEntries(
              Object.entries(inputFeedback.eventLatency).map(([type, value]) => [
                type,
                value.presentationFeedback,
              ]),
            )
          : null,
        inputFeedbackReason: inputFeedback.reason,
        incompleteInputEvents: inputFeedback.incompleteEvents,
        droppedIntervals: presentation.droppedIntervals,
        incompleteReporters: presentation.incompleteReporters,
      };
    }
    const inputTimes = new Map<string, number[]>();
    for (const input of inputs) {
      const times = inputTimes.get(input.type) ?? [];
      times.push(input.at);
      inputTimes.set(input.type, times);
    }
    const full: SkiaFrameSample[] = [];
    const other: SkiaFrameSample[] = [];
    for (const frame of frames) {
      const paintsWindow = Object.values(frame.pictureRoots).some((root) => {
        const outcomes: Partial<typeof root.outcomes> = root.outcomes;
        return (
          root.kind === "window" && ((outcomes.recorded ?? 0) > 0 || (outcomes.direct ?? 0) > 0)
        );
      });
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
      ...(controlDraws
        ? {
            controlDraw: {
              count: controlDraws.length,
              cpuDraw: controlDraws.length
                ? summarize(controlDraws.map((draw) => draw.duration))
                : null,
              ...(controlWork?.length ? { syntheticWork: summarize(controlWork) } : {}),
            },
            ...(inputWork.length ? { controlInputWork: summarize(inputWork) } : {}),
          }
        : {}),
      inputs,
      ...(activeInput ? { activeInput } : {}),
      // Measured delivery, not the driver's requested cadence. Never bridge
      // phase gaps (which include deliberate settle waits) into input spacing.
      inputDelivery: Object.fromEntries(
        [...inputTimes].map(([type, times]) => {
          const gaps = times.slice(1).map((at, i) => at - times[i]);
          const span = requirePresent(times.at(-1), "times.at(-1)") - times[0];
          return [
            type,
            {
              count: times.length,
              meanRateHz: span > 0 ? ((times.length - 1) * 1000) / span : null,
              gapsMs: gaps.length ? summarize(gaps) : null,
            },
          ];
        }),
      ),
      longTasks: capture.longTasks.filter((task) => inside(task.start)),
      presentation: summarizePresentation(events, phase.traceStart, phase.traceEnd, true),
      scheduler: summarizeScheduler(events, phase.traceStart, phase.traceEnd, true),
      input: summarizeEventLatency(events, phase.traceStart, phase.traceEnd, true),
    };
  });
}
