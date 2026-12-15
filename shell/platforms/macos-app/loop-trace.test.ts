import { describe, expect, test } from "bun:test";
import {
  createLoopTrace,
  mergeVsyncs,
  nearestVsync,
  spread,
  vsyncBefore,
  type LoopTraceSource,
} from "./loop-trace.ts";

describe("nearestVsync", () => {
  test("picks the closer neighbour", () => {
    const vsyncs = [0, 8.3, 16.7, 25];
    expect(nearestVsync(vsyncs, 9)).toBe(8.3);
    expect(nearestVsync(vsyncs, 15)).toBe(16.7);
    expect(nearestVsync(vsyncs, -4)).toBe(0);
    expect(nearestVsync(vsyncs, 40)).toBe(25);
    expect(nearestVsync([], 1)).toBeNull();
  });
});

test("vsyncBefore finds the last vsync at or before a time", () => {
  expect(vsyncBefore([0, 8, 16], 8)).toBe(8);
  expect(vsyncBefore([0, 8, 16], 15.9)).toBe(8);
  expect(vsyncBefore([4, 8], 1)).toBeNull();
});

test("mergeVsyncs adds only newer vsyncs and keeps the newest", () => {
  const known = [1, 2, 3];
  mergeVsyncs(known, [2, 3, 4, 5], 4);
  expect(known).toEqual([2, 3, 4, 5]);
});

test("spread", () => {
  expect(spread([])).toBeNull();
  expect(spread([2, 4])).toEqual({ mean: 3, sd: 1 });
});

describe("createLoopTrace", () => {
  function fakeSource() {
    let now = 100;
    const vsyncs = [
      { vsync: 91.7, target: 100 },
      { vsync: 100, target: 108.3 },
    ];
    let presents: { committed: number; shown: number }[] = [];
    const source: LoopTraceSource & {
      advance(ms: number): void;
      present(c: number, s: number): void;
    } = {
      vsyncs: () => vsyncs,
      presents: () => {
        const taken = presents;
        presents = [];
        return taken;
      },
      mediaNow: () => now,
      advance: (ms) => {
        now += ms;
      },
      present: (committed, shown) => presents.push({ committed, shown }),
    };
    return source;
  }

  test("is off unless the switch is on", () => {
    expect(createLoopTrace(fakeSource(), {})).toBeNull();
  });

  test("records turns, waits and presents against the vsyncs", () => {
    const source = fakeSource();
    const lines: string[] = [];
    const trace = createLoopTrace(source, { YORE_NATIVE_LOOP_TRACE: "1" }, (line) =>
      lines.push(line),
    );
    if (!trace) throw new Error("trace off");
    trace.turnBegin();
    source.advance(3);
    source.present(102, 116.6);
    // Its frame callbacks were given the time the frame was meant to show;
    // it was shown a vsync later.
    trace.turnEnd(true, 108.3);
    trace.waitBegin();
    source.advance(5);
    trace.waitEnd("paced");
    const dump = trace.dump();
    expect(dump.turns).toEqual([{ at: 100, wall: 3, busy: true, phase: 0, frame: 108.3 }]);
    expect(dump.waits).toEqual([{ at: 103, asleep: 5, reason: "paced" }]);
    expect(dump.presents).toEqual([
      { committed: 102, shown: 116.6, vsync: 100, commitPhase: 2, frameError: 116.6 - 108.3 },
    ]);
    expect(trace.nearestVsync(99)).toBe(100);
    // A summary line once a second has passed.
    source.advance(1000);
    trace.turnBegin();
    trace.turnEnd(false);
    expect(lines.length).toBe(1);
    expect(lines[0]).toStartWith("[native-loop] ");
    expect((globalThis as { yoreNativeLoop?: unknown }).yoreNativeLoop).toBeDefined();
    trace.dispose();
    expect((globalThis as { yoreNativeLoop?: unknown }).yoreNativeLoop).toBeUndefined();
  });

  test("the summary prints each second's change in the native wait's counters", () => {
    let stats = { waits: 10, input: 2 };
    const source = Object.assign(fakeSource(), { loopStats: () => stats });
    const lines: string[] = [];
    const trace = createLoopTrace(source, { YORE_NATIVE_LOOP_TRACE: "1" }, (line) =>
      lines.push(line),
    );
    if (!trace) throw new Error("trace off");
    const second = () => {
      source.advance(1001);
      trace.turnBegin();
      trace.turnEnd(false);
    };
    second();
    stats = { waits: 25, input: 3 };
    second();
    expect(lines[0]).toEndWith(' native={"waits":10,"input":2}');
    expect(lines[1]).toEndWith(' native={"waits":15,"input":1}');
    trace.dispose();
  });
});
