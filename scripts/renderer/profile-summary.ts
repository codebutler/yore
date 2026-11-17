import { required as requirePresent } from "../../sdk/std/testing/required.ts";
// CPU profiles include startup and task gaps. Use this to locate candidates,
// then verify them with the benchmark's warmed, per-scenario samples.
import { readFileSync } from "node:fs";
import {
  traceCpuProfiles,
  cpuProfileSchema,
  parseCpuTraceEvents,
  type CpuProfile,
} from "./trace-cpu-profile.ts";

const path = process.argv[2];
if (!path)
  throw new Error("Usage: profile-summary.ts PROFILE | TRACE [fromMs toMs after capture start]");
const input: unknown = JSON.parse(readFileSync(path, "utf8"));
if (typeof input === "object" && input !== null && "traceEvents" in input) {
  const events = parseCpuTraceEvents(input.traceEvents);
  const start = events.find((e: { name: string }) => e.name === "yore-skia-capture-start");
  const end = events.find((e: { name: string }) => e.name === "yore-skia-capture-end");
  if (!start || !end) throw new Error("Trace has no capture marks");
  const from = start.ts + Number(process.argv[3] ?? 0) * 1000;
  const to = process.argv.at(4) === undefined ? end.ts : start.ts + Number(process.argv[4]) * 1000;
  console.log(
    `Trace interval ${String((from - start.ts) / 1000)}–${String((to - start.ts) / 1000)} ms after capture start; sampled attribution only.`,
  );
  const profiles = traceCpuProfiles(events, from, to);
  if (!profiles.length) throw new Error("Trace contains no CPU profiles");
  if (!profiles.some((profile) => profile.samples.length))
    throw new Error("No CPU samples overlap the requested interval");
  for (const profile of profiles) {
    if (!profile.samples.length) continue;
    console.log(
      `\n${profile.pid === start.pid && profile.tid === start.tid ? "Main" : "Worker"} profile ${String(profile.id)}: pid ${String(profile.pid)}, tid ${String(profile.tid)}`,
    );
    summarize(profile);
  }
} else summarize(cpuProfileSchema.parse(input));

function summarize(profile: CpuProfile) {
  if (
    !Array.isArray(profile.nodes) ||
    !Array.isArray(profile.samples) ||
    profile.samples.length !== profile.timeDeltas.length
  )
    throw new Error("Expected a sampled V8 CPU profile with matching timeDeltas");
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const parents = new Map<number, number>();
  for (const node of profile.nodes)
    for (const child of node.children ?? []) parents.set(child, node.id);
  const own = new Map<number, number>(),
    inclusive = new Map<number, number>();
  let total = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    const sample = profile.samples[i],
      duration = profile.timeDeltas[i];
    if (
      sample === undefined ||
      duration === undefined ||
      !nodes.has(sample) ||
      !Number.isFinite(duration) ||
      duration < 0
    )
      throw new Error("Invalid profile sample");
    total += duration;
    own.set(sample, (own.get(sample) ?? 0) + duration);
    const visited = new Set<number>();
    for (let id: number | undefined = sample; id !== undefined; id = parents.get(id)) {
      if (visited.has(id)) throw new Error("Cycle in profile tree");
      visited.add(id);
      inclusive.set(id, (inclusive.get(id) ?? 0) + duration);
    }
  }
  console.log(
    `Sampled ${(total / 1000).toFixed(1)} ms; includes initialization and waits. Inclusive rows overlap.`,
  );
  for (const [label, times] of [
    ["Self", own],
    ["Inclusive", inclusive],
  ] as const) {
    console.log(`\n${label} time (top 25)`);
    for (const [id, duration] of [...times].sort((a, b) => b[1] - a[1]).slice(0, 25)) {
      const frame = requirePresent(nodes.get(id), "nodes.get(id)").callFrame;
      console.log(
        `${(duration / 1000).toFixed(2).padStart(10)} ms  ${((100 * duration) / total).toFixed(1).padStart(5)}%  ${frame.functionName || "(anonymous)"}  ${frame.url ?? ""}:${String((frame.lineNumber ?? -1) + 1)}`,
      );
    }
  }
}
