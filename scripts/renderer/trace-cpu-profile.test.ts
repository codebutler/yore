import { expect, test } from "bun:test";
import { traceCpuProfiles } from "./trace-cpu-profile.ts";

const profile = (pid = 1) => ({
  name: "Profile",
  pid,
  tid: 10,
  ts: 0,
  id: "p",
  args: { data: { startTime: 0 } },
});
const chunk = (pid = 1) => ({
  name: "ProfileChunk",
  pid,
  tid: 99,
  ts: 20,
  id: "p",
  args: {
    data: {
      cpuProfile: {
        nodes: [
          { id: 1, callFrame: { functionName: "root" } },
          { id: 2, parent: 1, callFrame: { functionName: "work" } },
          { id: 3, parent: 1, callFrame: { functionName: "other" } },
        ],
        samples: [2, 3, 2, 3],
      },
      timeDeltas: [10, -2, 7, 5],
    },
  },
});

test("trace CPU attribution joins sampler threads and clips sorted sample intervals", () => {
  const [result] = traceCpuProfiles([chunk(), profile()], 9, 18);
  expect(result!.tid).toBe(10);
  expect(result!.samples).toEqual([3, 2, 2]);
  expect(result!.timeDeltas).toEqual([1, 5, 3]);
  expect(result!.nodes[0]!.children).toEqual([2, 3]);
});

test("trace CPU identities remain separate across processes", () => {
  const results = traceCpuProfiles([profile(), profile(2), chunk(), chunk(2)], 0, 20);
  expect(results.map((p) => p.pid)).toEqual([1, 2]);
  expect(results[0]!.timeDeltas).toEqual(results[1]!.timeDeltas);
});

test("trace CPU attribution rejects missing metadata and malformed samples", () => {
  expect(() => traceCpuProfiles([chunk()], 0, 20)).toThrow("Profile event");
  const bad = chunk();
  bad.args.data.timeDeltas.pop();
  expect(() => traceCpuProfiles([profile(), bad], 0, 20)).toThrow("length");
  expect(() => traceCpuProfiles([], 20, 0)).toThrow("interval");
});
