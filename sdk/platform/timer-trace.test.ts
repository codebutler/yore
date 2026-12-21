import { expect, test } from "bun:test";
import { installTimerTrace, timerSite, type TimerGlobals } from "./timer-trace.ts";

function fakeTimers() {
  const pending: Array<() => void> = [];
  const globals: TimerGlobals = {
    setTimeout: (callback) => {
      pending.push(() => {
        (callback as () => void)();
      });
      return pending.length;
    },
    setInterval: (callback) => {
      pending.push(() => {
        (callback as () => void)();
      });
      return pending.length;
    },
  };
  const fire = (index: number) => {
    const callback = pending[index];
    if (!callback) throw new Error(`no timer ${String(index)}`);
    callback();
  };
  return { globals, fire };
}

test("counts each timer's fires by the stack that made it, busiest first", () => {
  const { globals, fire } = fakeTimers();
  let clock = 0;
  const lines: string[] = [];
  let stack =
    "Error\n    at feedObstacles (desktop-visual.ts:96:19)\n    at start (desktop-visual.ts:110:1)";
  const trace = installTimerTrace({
    globals,
    now: () => clock,
    log: (line) => lines.push(line),
    stack: () => stack,
  });
  let ran = 0;
  globals.setInterval(() => ran++, 100);
  stack = "Error\n    at sleep (presentation.ts:110:5)";
  globals.setTimeout(() => ran++, 250);
  for (let i = 0; i < 3; i++) fire(0);
  fire(1);
  const entries = trace.flush();
  expect(ran).toBe(4);
  expect(entries).toEqual([
    {
      kind: "interval",
      ms: 100,
      fires: 3,
      at: "interval:100 feedObstacles (desktop-visual.ts:96:19) < start (desktop-visual.ts:110:1)",
    },
    { kind: "timeout", ms: 250, fires: 1, at: "timeout:250 sleep (presentation.ts:110:5)" },
  ]);
  expect(lines[0]).toStartWith("[timer-trace] ");
  trace.uninstall();
  globals.setTimeout(() => ran++, 0);
  fire(2);
  expect(trace.flush()).toEqual([]);
});

test("a window's end logs the window", () => {
  const { globals, fire } = fakeTimers();
  let clock = 0;
  const lines: string[] = [];
  installTimerTrace({ globals, now: () => clock, log: (line) => lines.push(line), windowMs: 1000 });
  globals.setInterval(() => {}, 100);
  fire(0);
  clock = 1200;
  fire(0);
  expect(lines.length).toBe(1);
});

test("the site leaves out the trace's own frames", () => {
  expect(
    timerSite("Error\n at traced (timer-trace.ts:1:1)\n at a (x.ts:1:1)\n at b (y.ts:2:2)", 1),
  ).toBe("a (x.ts:1:1)");
});
