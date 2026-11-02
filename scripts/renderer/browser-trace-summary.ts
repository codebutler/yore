// Chrome trace collected by the repository-pinned agent-browser trace start/stop.
// Event durations are inclusive CPU-thread spans (including waits), NOT GPU timer queries.
import { summarize } from "./performance-stats.ts";
import { summarizeInteractionTrace } from "./interaction-trace.ts";

const path = process.argv[2];
if (!path)
  throw new Error(
    "Usage: bun scripts/renderer/browser-trace-summary.ts TRACE.json [INTERACTION.json]",
  );
const { parseBrowserTrace, summarizePresentation, summarizeScheduler, summarizeEventLatency } =
  await import("./browser-trace.ts");
const events = parseBrowserTrace(await Bun.file(path).text()).sort((a, b) => a.ts - b.ts);
const starts = events.filter((event) => event.name === "yore-skia-capture-start");
const ends = events.filter((event) => event.name === "yore-skia-capture-end");
if (starts.length !== 1 || ends.length !== 1)
  throw new Error("Trace must contain exactly one complete Skia capture interval");
const start = starts[0]!.ts,
  end = ends[0]!.ts;
if (!(end > start)) throw new Error("Invalid capture interval");
const captureFile = process.argv[3] ? await Bun.file(process.argv[3]).json() : null;
// Drivers wrap the passive capture in result; direct console exports do not.
const capture = captureFile?.result ?? captureFile;
const threads = new Map(
  events
    .filter((e) => e.name === "thread_name")
    .map((e) => [`${e.pid}:${e.tid}`, e.args?.name ?? String(e.tid)]),
);
const groups = new Map<string, number[]>();
const states: Record<string, number> = {};
let highLatency = 0,
  missingContent = 0;
for (const event of events) {
  if (event.ts < start || event.ts >= end) continue;
  if (event.name === "PipelineReporter" && event.args?.frame_reporter) {
    const reporter = event.args.frame_reporter;
    const state = reporter.state ?? "unknown";
    states[state] = (states[state] ?? 0) + 1;
    if (reporter.has_high_latency) highLatency++;
    if (reporter.has_missing_content) missingContent++;
  }
  if (event.ph !== "X" || !Number.isFinite(event.dur) || event.dur! < 0) continue;
  const key = `${event.pid}:${event.tid} ${threads.get(`${event.pid}:${event.tid}`) ?? "unknown"} / ${event.name}`;
  let durations = groups.get(key);
  if (!durations) groups.set(key, (durations = []));
  durations.push(Math.min(event.dur!, end - event.ts) / 1000);
}
console.log(
  JSON.stringify(
    {
      schema: "skia-chrome-trace-summary-v5",
      intervalMs: (end - start) / 1000,
      // Reporter instances can describe main/compositor partial frames separately;
      // counts must not be divided into a display-FPS or dropped-frame percentage.
      pipelineReporters: { states, highLatency, missingContent },
      presentation: summarizePresentation(events, start, end, true),
      scheduler: summarizeScheduler(events, start, end, true),
      input: summarizeEventLatency(events, start, end, true),
      ...(capture ? { perPhase: summarizeInteractionTrace(events, start, end, capture) } : {}),
      inclusiveThreadSpans: [...groups]
        .map(([event, values]) => ({
          event,
          totalMs: values.reduce((sum, value) => sum + value, 0),
          ...summarize(values),
        }))
        .sort((a, b) => b.totalMs - a.totalMs)
        .slice(0, 60),
    },
    null,
    2,
  ),
);
