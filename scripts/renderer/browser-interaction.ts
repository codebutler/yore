// Passive capture: only actual desktop draws are recorded. No rAF heartbeat.
import { skiaFrameProfiler } from "../../sdk/platform/renderer/skia-performance.ts";
import { canvasPresentationInfo } from "../../sdk/platform/renderer/dom/canvas-presentation.ts";
import { claimBrowserCapture, collectFrames } from "./frame-capture.ts";
import { summarize } from "./performance-stats.ts";

function startCapture(label: string, capacity: number) {
  const release = claimBrowserCapture("interaction");
  const wasEnabled = skiaFrameProfiler.enabled;
  let stream: ReturnType<typeof collectFrames> | undefined;
  let observer: PerformanceObserver | undefined;
  const inputs: { type: string; at: number; key?: string; code?: string }[] = [];
  const longTasks: { start: number; duration: number }[] = [];
  const phases: { label: string; at: number }[] = [];
  const visibilityChanges: { state: string; at: number }[] = [];
  let overflow = false;
  let started = Infinity;
  const inputTypes = ["keydown", "wheel", "pointerdown", "pointerup"] as const;
  const input = (event: Event) => {
    if (inputs.length < 5000)
      inputs.push({
        type: event.type,
        at: performance.now(),
        ...(event.type === "keydown"
          ? {
              key: (event as KeyboardEvent).key,
              code: (event as KeyboardEvent).code,
            }
          : {}),
      });
    else overflow = true;
  };
  const visibility = () => {
    if (visibilityChanges.length < 100)
      visibilityChanges.push({ state: document.visibilityState, at: performance.now() });
    else overflow = true;
  };
  const recordTasks = (entries: PerformanceEntry[]) => {
    for (const entry of entries)
      if (entry.startTime >= started) {
        if (longTasks.length < 1000)
          longTasks.push({ start: entry.startTime, duration: entry.duration });
        else overflow = true;
      }
  };
  const dispose = () => {
    stream?.dispose();
    observer?.disconnect();
    for (const type of inputTypes) document.removeEventListener(type, input, true);
    document.removeEventListener("visibilitychange", visibility);
    skiaFrameProfiler.enabled = wasEnabled;
    release();
  };
  try {
    if (document.visibilityState !== "visible") throw new Error("Capture requires a visible page");
    // Driver queries may block on GPU work. Keep them outside the marked interval.
    const presentations = [...document.querySelectorAll("canvas")].flatMap((canvas) => {
      const info = canvasPresentationInfo(canvas);
      return info ? [info] : [];
    });
    const capturedStream = collectFrames(skiaFrameProfiler, capacity);
    stream = capturedStream;
    const longTasksSupported = PerformanceObserver.supportedEntryTypes.includes("longtask");
    if (longTasksSupported) {
      observer = new PerformanceObserver((list) => {
        recordTasks(list.getEntries());
      });
      observer.observe({ type: "longtask" });
    }
    for (const type of inputTypes)
      document.addEventListener(type, input, { capture: true, passive: true });
    document.addEventListener("visibilitychange", visibility);
    performance.clearMarks("yore-skia-capture-start");
    performance.clearMarks("yore-skia-capture-end");
    started = performance.mark("yore-skia-capture-start").startTime;
    skiaFrameProfiler.enabled = true;
    const environment = {
      userAgent: navigator.userAgent,
      hardwareConcurrency: navigator.hardwareConcurrency,
      devicePixelRatio,
      viewport: { width: innerWidth, height: innerHeight },
      focused: document.hasFocus(),
      presentations,
      longTasksSupported,
      visibilityChanges,
    };
    return {
      started,
      mark(label: string) {
        if (!label || label.length > 80 || phases.length >= 100)
          throw new Error("Invalid interaction phase or phase capacity exceeded");
        phases.push({ label, at: performance.now() });
      },
      finish() {
        try {
          const ended = performance.mark("yore-skia-capture-end").startTime;
          recordTasks(observer?.takeRecords() ?? []);
          if (overflow) throw new Error("Interaction capture exceeded its observation capacity");
          const rendererFrames = capturedStream.finish();
          const intervals = [{ label: "capture", at: started }, ...phases];
          const perPhase = intervals.map((phase, index) => {
            const until = intervals[index + 1]?.at ?? ended;
            const frames = rendererFrames.filter((f) => f.start >= phase.at && f.start < until);
            return {
              label: phase.label,
              started: phase.at,
              ended: until,
              selection: "samples starting in the phase; durations are not clipped",
              rendererFrames: frames.length,
              cpuDraw: frames.length ? summarize(frames.map((f) => f.duration)) : null,
              inputs: inputs.filter((i) => i.at >= phase.at && i.at < until),
              longTasks: longTasks.filter((t) => t.start >= phase.at && t.start < until),
            };
          });
          return {
            schema: "skia-browser-interaction-v1",
            label,
            started,
            ended,
            environment,
            inputs,
            phases,
            perPhase,
            longTasks,
            rendererFrames,
            cpuDraw: rendererFrames.length
              ? summarize(rendererFrames.map((f) => f.duration))
              : null,
          };
        } finally {
          dispose();
        }
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

let active: ReturnType<typeof startCapture> | null = null;
export function beginInteractionCapture(label = "manual", capacity = 5000) {
  if (active) throw new Error("Interaction capture already active");
  active = startCapture(label, capacity);
  return { started: active.started };
}
export function markInteractionPhase(label: string): void {
  if (!active) throw new Error("No interaction capture active");
  active.mark(label);
}
export function finishInteractionCapture() {
  if (!active) throw new Error("No interaction capture active");
  const capture = active;
  active = null;
  return capture.finish();
}
export function cancelInteractionCapture(): void {
  active?.dispose();
  active = null;
}
