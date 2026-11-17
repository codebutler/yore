// Import through agent-browser after the service-worker-controlled Skia desktop boots.
// This deliberately requests a heartbeat: its idle run is NOT an idle-power test.
import { skiaFrameProfiler } from "../../sdk/platform/renderer/skia-performance.ts";
import { frameCadence, summarize } from "./performance-stats.ts";
import { canvasPresentationInfo } from "../../sdk/platform/renderer/dom/canvas-presentation.ts";
import { claimBrowserCapture } from "./frame-capture.ts";

/** A bounded capture of browser callback cadence, long tasks and Skia CPU work.
 * `step` runs on the page thread; its time is included separately from drawing.
 * Neither rAF timestamps nor surface.flush prove pixels reached the display. */
export async function captureBrowserPerformance(
  options: {
    frames?: number;
    refreshHz?: number;
    warmup?: number;
    label?: string;
    step?: (frame: number) => void;
    /** Disable inside a GL census: driver metadata queries can synchronously
     * drain queued work. Read canvasPresentationInfo separately beforehand. */
    describePresentation?: boolean;
  } = {},
) {
  const frames = options.frames ?? 120;
  const refreshHz = options.refreshHz ?? 60;
  const warmup = options.warmup ?? 12;
  if (!Number.isInteger(frames) || frames < 2 || frames > 180)
    throw new Error("Capture requires 2–180 frames");
  if (!Number.isFinite(refreshHz) || refreshHz <= 0)
    throw new Error("Expected a positive refresh rate");
  if (!Number.isInteger(warmup) || warmup < 0 || warmup > 120)
    throw new Error("Warmup requires 0–120 frames");
  if (document.visibilityState !== "visible") throw new Error("Capture requires a visible page");
  const release = claimBrowserCapture("heartbeat");
  const wasEnabled = skiaFrameProfiler.enabled;
  const timestamps: number[] = [];
  const arrivals: number[] = [];
  const updateStarts: number[] = [];
  const callbackDelays: number[] = [];
  const updates: number[] = [];
  const tasks: { start: number; duration: number }[] = [];
  const visibility: { at: number; state: string }[] = [];
  const onVisibility = () =>
    visibility.push({ at: performance.now(), state: document.visibilityState });
  const recordTasks = (entries: PerformanceEntry[]) => {
    for (const entry of entries) {
      if (entry.startTime >= started && tasks.length < 1000)
        tasks.push({ start: entry.startTime, duration: entry.duration });
    }
  };
  let observer: PerformanceObserver | undefined;
  let timer = 0;
  let pending = 0;
  let longTasksSupported = false;
  let started = Infinity;
  try {
    document.addEventListener("visibilitychange", onVisibility);
    if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
      observer = new PerformanceObserver((list) => {
        recordTasks(list.getEntries());
      });
      observer.observe({ type: "longtask" });
      longTasksSupported = true;
    }
    skiaFrameProfiler.reset();
    skiaFrameProfiler.enabled = true;
    await new Promise<void>((resolve, reject) => {
      timer = window.setTimeout(() => {
        reject(new Error("Frame capture timed out"));
      }, 30000);
      let warmed = 0;
      const tick = (time: number) => {
        try {
          if (warmed < warmup) {
            options.step?.(warmed);
            warmed++;
            pending = requestAnimationFrame(tick);
            return;
          }
          if (!timestamps.length) {
            skiaFrameProfiler.reset();
            started = performance.now();
            performance.clearMarks("yore-skia-capture-start");
            performance.clearMarks("yore-skia-capture-end");
            performance.mark("yore-skia-capture-start");
          }
          timestamps.push(time);
          const arrived = performance.now();
          arrivals.push(arrived);
          callbackDelays.push(Math.max(0, arrived - time));
          // One trailing heartbeat allows the final update to reach the renderer.
          if (timestamps.length > frames) {
            resolve();
            return;
          }
          const start = performance.now();
          updateStarts.push(start);
          options.step?.(warmup + timestamps.length - 1);
          updates.push(performance.now() - start);
          pending = requestAnimationFrame(tick);
        } catch (error) {
          reject(
            error instanceof Error
              ? error
              : new Error("Frame capture callback failed", { cause: error }),
          );
        }
      };
      pending = requestAnimationFrame(tick);
    });
    recordTasks(observer?.takeRecords() ?? []);
    performance.mark("yore-skia-capture-end");
    const samples = skiaFrameProfiler.frames();
    return {
      schema: "skia-browser-cadence-v3",
      warmup,
      label: options.label ?? "manual",
      started,
      ended: performance.now(),
      environment: {
        userAgent: navigator.userAgent,
        hardwareConcurrency: navigator.hardwareConcurrency,
        devicePixelRatio,
        viewport: { width: innerWidth, height: innerHeight },
        focused: document.hasFocus(),
        longTasksSupported,
        visibilityChanges: visibility,
        presentations:
          options.describePresentation === false
            ? []
            : Array.from(document.querySelectorAll("canvas")).flatMap((canvas) => {
                const info = canvasPresentationInfo(canvas);
                return info ? [info] : [];
              }),
      },
      cadence: frameCadence(timestamps, refreshHz),
      // Headless begin-frame timestamps can stay regular while JS arrives late.
      arrivalCadence: frameCadence(arrivals, refreshHz),
      callbackDelay: summarize(callbackDelays),
      update: summarize(updates),
      cpuDraw: samples.length ? summarize(samples.map((frame) => frame.duration)) : null,
      // A full ring may omit earlier draws. Never silently claim it is complete.
      rendererRingMayHaveWrapped: samples.length === skiaFrameProfiler.capacity,
      timestamps,
      arrivals,
      updateStarts,
      callbackDelays,
      updates,
      longTasks: tasks,
      rendererFrames: samples,
      trace: skiaFrameProfiler.trace(),
    };
  } finally {
    cancelAnimationFrame(pending);
    clearTimeout(timer);
    observer?.disconnect();
    document.removeEventListener("visibilitychange", onVisibility);
    skiaFrameProfiler.enabled = wasEnabled;
    release();
  }
}
