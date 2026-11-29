// Chrome trace collected by the repository-pinned agent-browser trace start/stop.
// Event durations are inclusive CPU-thread spans (including waits), NOT GPU timer queries.
import { summarizeInteractionTrace, parseInteractionCapture } from "./interaction-trace.ts";

const args = process.argv.slice(2);
const includeTimeline = args.includes("--input-timeline");
const files = args.filter((arg) => arg !== "--input-timeline");
const path = files[0];
if (!path || files.length > 2 || files.some((file) => file.startsWith("--")))
  throw new Error(
    "Usage: bun scripts/renderer/browser-trace-summary.ts TRACE.json [INTERACTION.json] [--input-timeline]",
  );
const {
  parseBrowserTrace,
  isTimedTraceEvent,
  summarizePresentation,
  summarizeScheduler,
  summarizeEventLatency,
  summarizeInclusiveThreadSpans,
} = await import("./browser-trace.ts");
const events = parseBrowserTrace(await Bun.file(path).text())
  .filter(isTimedTraceEvent)
  .sort((a, b) => a.ts - b.ts);
const starts = events.filter((event) => event.name === "yore-skia-capture-start");
const ends = events.filter((event) => event.name === "yore-skia-capture-end");
if (starts.length !== 1 || ends.length !== 1)
  throw new Error("Trace must contain exactly one complete Skia capture interval");
const start = starts[0].ts,
  end = ends[0].ts;
if (!(end > start)) throw new Error("Invalid capture interval");
const captureFile: unknown = files[1] ? await Bun.file(files[1]).json() : null;
// Drivers wrap the passive capture in result; direct console exports do not.
const candidate =
  captureFile !== null && typeof captureFile === "object" && "result" in captureFile
    ? (captureFile.result ?? captureFile)
    : captureFile;
const capture = candidate ? parseInteractionCapture(candidate) : null;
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
}
console.log(
  JSON.stringify(
    {
      schema: "skia-chrome-trace-summary-v6",
      intervalMs: (end - start) / 1000,
      // Reporter instances can describe main/compositor partial frames separately;
      // counts must not be divided into a display-FPS or dropped-frame percentage.
      pipelineReporters: { states, highLatency, missingContent },
      presentation: summarizePresentation(events, start, end, true),
      scheduler: summarizeScheduler(events, start, end, true),
      input: summarizeEventLatency(events, start, end, true, includeTimeline),
      ...(capture ? { perPhase: summarizeInteractionTrace(events, start, end, capture) } : {}),
      inclusiveThreadSpans: summarizeInclusiveThreadSpans(events, start, end),
    },
    null,
    2,
  ),
);
