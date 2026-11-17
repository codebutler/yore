import { required as requirePresent } from "../../sdk/std/testing/required.ts";
import { z } from "zod";
/** Sample attribution only: trace profiles are not wall-clock benchmark scores. */
export interface CpuNode {
  id: number;
  parent?: number;
  callFrame: { functionName: string; url?: string; lineNumber?: number };
  children?: number[];
}
export interface CpuProfile {
  nodes: CpuNode[];
  samples: number[];
  timeDeltas: number[];
}
const cpuNodeSchema = z.looseObject({
  id: z.number(),
  parent: z.number().optional(),
  children: z.array(z.number()).optional(),
  callFrame: z.looseObject({
    functionName: z.string(),
    url: z.string().optional(),
    lineNumber: z.number().optional(),
  }),
});
export const cpuProfileSchema = z.looseObject({
  nodes: z.array(cpuNodeSchema),
  samples: z.array(z.number()),
  timeDeltas: z.array(z.number()),
});
const cpuTraceRecordSchema = z.looseObject({
  name: z.string().optional(),
  pid: z.number().optional(),
  tid: z.number().optional(),
  ts: z.number().optional(),
  id: z.union([z.string(), z.number()]).optional(),
  args: z
    .looseObject({
      data: z
        .looseObject({
          startTime: z.number().optional(),
          cpuProfile: z
            .looseObject({
              nodes: z.array(cpuNodeSchema).optional(),
              samples: z.array(z.number()).optional(),
            })
            .optional(),
          timeDeltas: z.array(z.number()).optional(),
        })
        .optional(),
    })
    .optional(),
});
type CpuTraceRecord = z.infer<typeof cpuTraceRecordSchema>;
type Event = CpuTraceRecord & { name: string; pid: number; tid: number; ts: number };
/** Keep metadata permissive; only complete timed records enter CPU attribution. */
export function parseCpuTraceEvents(value: unknown): Event[] {
  return z
    .array(cpuTraceRecordSchema)
    .parse(value)
    .filter(
      (event): event is Event =>
        typeof event.name === "string" &&
        typeof event.pid === "number" &&
        typeof event.tid === "number" &&
        typeof event.ts === "number",
    );
}

/** Profile chunks are emitted on sampler threads. Join by process/profile id,
 * not tid, reconstruct absolute sample timestamps, then sort (V8 can emit
 * negative deltas). Attribute each sample until its successor, clipped to the
 * requested trace-clock interval. This is statistical attribution, not timing. */
export function traceCpuProfiles(events: readonly Event[], start: number, end: number) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start)
    throw new Error("Invalid CPU attribution interval");
  const sorted = [...events].sort((a, b) => a.ts - b.ts);
  const profiles = new Map<
    string,
    {
      pid: number;
      tid: number;
      id: string | number;
      at: number;
      nodes: Map<number, CpuNode>;
      points: { at: number; id: number }[];
    }
  >();
  for (const event of sorted) {
    if (event.name !== "Profile" && event.name !== "ProfileChunk") continue;
    const key = `${String(event.pid)}:${String(event.id)}`;
    const data = event.args?.data;
    if (event.name === "Profile") {
      if (
        !data ||
        typeof data.startTime !== "number" ||
        !Number.isFinite(data.startTime) ||
        event.id === undefined
      )
        throw new Error("Profile has no start timestamp or identity");
      if (profiles.has(key)) throw new Error("Duplicate CPU profile identity");
      profiles.set(key, {
        pid: event.pid,
        tid: event.tid,
        id: event.id,
        at: data.startTime,
        nodes: new Map(),
        points: [],
      });
      continue;
    }
    const profile = profiles.get(key);
    if (!profile) throw new Error("CPU profile chunk has no Profile event");
    for (const node of data?.cpuProfile?.nodes ?? []) profile.nodes.set(node.id, { ...node });
    const samples = data?.cpuProfile?.samples ?? [];
    const deltas = data?.timeDeltas ?? [];
    if (samples.length !== deltas.length)
      throw new Error("CPU samples and deltas differ in length");
    for (let i = 0; i < samples.length; i++) {
      if (!Number.isFinite(deltas[i])) throw new Error("Invalid CPU sample delta");
      profile.at += requirePresent(deltas[i], "expected sample duration");
      profile.points.push({ at: profile.at, id: samples[i] });
    }
  }
  return [...profiles.values()].map((profile) => {
    const samples: number[] = [],
      timeDeltas: number[] = [];
    profile.points.sort((a, b) => a.at - b.at);
    for (let i = 0; i + 1 < profile.points.length; i++) {
      const point = profile.points[i];
      const duration = Math.min(end, profile.points[i + 1].at) - Math.max(start, point.at);
      if (duration <= 0) continue;
      if (!profile.nodes.has(point.id)) throw new Error("CPU sample names an unknown node");
      samples.push(point.id);
      timeDeltas.push(duration);
    }
    for (const node of profile.nodes.values()) {
      if (node.parent === undefined) continue;
      const parent = profile.nodes.get(node.parent);
      if (!parent) throw new Error("CPU node names an unknown parent");
      parent.children = [...new Set([...(parent.children ?? []), node.id])];
    }
    return {
      pid: profile.pid,
      tid: profile.tid,
      id: profile.id,
      nodes: [...profile.nodes.values()],
      samples,
      timeDeltas,
    };
  });
}
