// CPU profiles include startup and task gaps. Use this to locate candidates,
// then verify them with the benchmark's warmed, per-scenario samples.
import { readFileSync } from "node:fs";

const path = process.argv[2];
if (!path) throw new Error("Usage: bun scripts/renderer/profile-summary.ts capture.cpuprofile");
interface Node {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  children?: number[];
}
const profile = JSON.parse(readFileSync(path, "utf8")) as {
  nodes: Node[];
  samples: number[];
  timeDeltas: number[];
};
if (
  !Array.isArray(profile.nodes) ||
  !Array.isArray(profile.samples) ||
  profile.samples.length !== profile.timeDeltas?.length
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
  const sample = profile.samples[i]!,
    duration = profile.timeDeltas[i]!;
  if (!nodes.has(sample) || !Number.isFinite(duration) || duration < 0)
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
    const frame = nodes.get(id)!.callFrame;
    console.log(
      `${(duration / 1000).toFixed(2).padStart(10)} ms  ${((100 * duration) / total).toFixed(1).padStart(5)}%  ${frame.functionName || "(anonymous)"}  ${frame.url}:${frame.lineNumber + 1}`,
    );
  }
}
