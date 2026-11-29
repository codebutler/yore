import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { GpuFrameTimer, type GpuTimerGl } from "./gpu-frame-timer.ts";

// A WebGL2 query stand-in: each query's result becomes available when the
// test says so; `disjoint` is read-and-clear, as the extension specifies.
function fakeGl() {
  const queries = new Map<object, { ns: number; available: boolean }>();
  let active: object | null = null;
  let order = 0;
  const state = { disjoint: false, created: 0, deleted: 0 };
  const gl: GpuTimerGl & typeof state = Object.assign(state, {
    QUERY_RESULT: 1,
    QUERY_RESULT_AVAILABLE: 2,
    createQuery() {
      state.created++;
      return { id: order++ } as unknown as WebGLQuery;
    },
    deleteQuery() {
      state.deleted++;
    },
    beginQuery(_target: number, query: WebGLQuery) {
      if (active) throw new Error("a query is already active");
      active = query;
      // Re-inserted, so the map keeps begin order for a reused query.
      queries.delete(query);
      queries.set(query, { ns: 0, available: false });
    },
    endQuery() {
      if (!active) throw new Error("no active query");
      active = null;
    },
    getQueryParameter(query: WebGLQuery, pname: number) {
      const q = requireFixture(
        queries.get(query),
        "gpu-frame-timer.test.ts:33: expected queries.get(query)",
      );
      return pname === 2 ? q.available : q.ns;
    },
    getParameter() {
      const disjoint = state.disjoint;
      state.disjoint = false;
      return disjoint;
    },
  });
  const finish = (ms: number[]) => {
    const pending = [...queries.values()].filter((q) => !q.available);
    ms.forEach((value, i) => {
      if (pending[i]) Object.assign(pending[i], { ns: value * 1e6, available: true });
    });
  };
  return { gl, finish, active: () => active };
}
const ext = { TIME_ELAPSED_EXT: 10, GPU_DISJOINT_EXT: 11 };

test("a frame's GPU time is delivered to the frame that began it, frames later", () => {
  const { gl, finish } = fakeGl();
  const got: [number, number][] = [];
  const timer = new GpuFrameTimer(gl, ext, (key, ms) => got.push([key, ms]));
  timer.begin(100);
  timer.end();
  timer.begin(200);
  timer.end();
  expect(got).toEqual([]);
  finish([1.5]);
  timer.begin(300); // collects what is available, in order
  timer.end();
  expect(got).toEqual([[100, 1.5]]);
  finish([2, 3]);
  timer.collect();
  expect(got).toEqual([
    [100, 1.5],
    [200, 2],
    [300, 3],
  ]);
  expect(timer.waiting).toBe(false);
  // Queries are reused once their results are read.
  timer.begin(400);
  timer.end();
  expect(gl.created).toBe(2); // 300 took 100's query; 400 took 200's
});

test("results arrive in order: a later available result waits for an earlier one", () => {
  const { gl, finish } = fakeGl();
  const got: number[] = [];
  const timer = new GpuFrameTimer(gl, ext, (key) => got.push(key));
  timer.begin(1);
  timer.end();
  timer.begin(2);
  timer.end();
  finish([0, 4]); // both available
  timer.collect();
  expect(got).toEqual([1, 2]);
});

test("a disjoint event drops every result in flight", () => {
  const { gl, finish } = fakeGl();
  const got: number[] = [];
  const lines: string[] = [];
  const timer = new GpuFrameTimer(
    gl,
    ext,
    (key) => got.push(key),
    (line) => lines.push(line),
  );
  timer.begin(1);
  timer.end();
  timer.begin(2);
  timer.end();
  finish([1, 1]);
  gl.disjoint = true;
  timer.collect();
  expect(got).toEqual([]);
  expect(timer.dump()).toMatchObject({ disjoint: 1, dropped: 2, pending: 0 });
  expect(lines[0]).toStartWith("[skia-gpu-timer] disjoint");
  // The next frame is timed normally.
  timer.begin(3);
  timer.end();
  finish([2]);
  timer.collect();
  expect(got).toEqual([3]);
});

test("an unpresented frame ends its query but delivers nothing", () => {
  const { gl, finish, active } = fakeGl();
  const got: number[] = [];
  const timer = new GpuFrameTimer(gl, ext, (key) => got.push(key));
  timer.begin(1);
  timer.end(false);
  expect(active()).toBe(null);
  // A frame begun while one is still active ends that one first, unkept.
  timer.begin(2);
  timer.begin(3);
  timer.end();
  finish([1, 1, 1]);
  timer.collect();
  expect(got).toEqual([3]);
});

test("frames past the in-flight limit are skipped, not queued without bound", () => {
  const { gl } = fakeGl();
  const timer = new GpuFrameTimer(gl, ext, () => {});
  for (let i = 0; i < 12; i++) {
    timer.begin(i);
    timer.end();
  }
  expect(timer.dump()).toMatchObject({ timed: 8, skipped: 4, pending: 8 });
  timer.dispose();
  expect(gl.deleted).toBe(8);
});
