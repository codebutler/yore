import { expect, test } from "bun:test";
import { createIosTurnDebug, type IosTurnFrame } from "./turn-debug.ts";

function harness(thresholdMs: number) {
  let clock = 0;
  const lines: string[] = [];
  let counted: Record<string, number> | null = null;
  let frames: IosTurnFrame[] = [];
  const debug = createIosTurnDebug({
    thresholdMs,
    now: () => clock,
    log: (line) => lines.push(line),
    takeTurn: () => {
      const taken = counted;
      counted = null;
      return taken;
    },
    takeFrames: () => frames.splice(0),
  });
  return {
    debug,
    lines,
    tick(ms: number) {
      clock += ms;
    },
    count(values: Record<string, number>) {
      counted = values;
    },
    frame(frame: IosTurnFrame) {
      frames = [...frames, frame];
    },
  };
}

test("a long turn is logged with its sections, the turn watch and its frames", () => {
  const h = harness(50);
  h.debug.begin();
  h.tick(3);
  h.debug.mark("events");
  h.tick(900);
  h.count({ "layout.ms": 812.34, layout: 1, "image.decode": 2 });
  h.frame({ duration: 880, phases: { observe: { duration: 812.3 }, compose: { duration: 60 } } });
  h.debug.mark("advance");
  h.debug.end();
  expect(h.lines).toHaveLength(1);
  const line = h.lines[0] ?? "";
  expect(line.startsWith("[ios-turn] ")).toBe(true);
  expect(JSON.parse(line.slice("[ios-turn] ".length))).toEqual({
    ms: 903,
    sections: { events: 3, advance: 900 },
    turn: { "layout.ms": 812.3, layout: 1, "image.decode": 2 },
    frames: [{ ms: 880, observe: 812.3, compose: 60 }],
  });
});

test("a short turn logs nothing and drops what it counted", () => {
  const h = harness(50);
  h.debug.begin();
  h.tick(4);
  h.count({ wheel: 1 });
  h.frame({ duration: 3, phases: {} });
  h.debug.mark("advance");
  h.debug.end();
  expect(h.lines).toEqual([]);
  // The next long turn does not inherit the short turn's counts.
  h.debug.begin();
  h.tick(60);
  h.debug.mark("advance");
  h.debug.end();
  expect(JSON.parse((h.lines[0] ?? "").slice("[ios-turn] ".length))).toEqual({
    ms: 60,
    sections: { advance: 60 },
    turn: {},
    frames: [],
  });
});

test("work counted between turns is not the next turn's", () => {
  const h = harness(10);
  h.count({ "image.decode": 5 });
  h.debug.begin();
  h.tick(20);
  h.debug.mark("events");
  h.debug.end();
  const logged = JSON.parse((h.lines[0] ?? "").slice("[ios-turn] ".length)) as { turn: unknown };
  expect(logged.turn).toEqual({});
});
