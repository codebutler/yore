import { required as requireFixture } from "../std/testing/required.ts";
// Executed tests for the Wren debugger (Wrench W2): the fork's line hook,
// driven through a worker VM exactly as Scribe drives it.
import { describe, expect, test } from "bun:test";
import { attributePause, createVM, type WrenDebugPause, type WrenVM } from "./index.ts";
import type { RawDebugPause } from "./debug-protocol.ts";

type Session = {
  vm: WrenVM;
  done: Promise<number>;
  output: () => string;
  /** The next stop, whether or not it already happened. */
  next: () => Promise<WrenDebugPause>;
};

async function debugSession(
  source: string,
  breakpoints: number[],
  opts: { stdlib?: boolean; stepInto?: boolean } = {},
): Promise<Session> {
  const stops: WrenDebugPause[] = [];
  const waiting: Array<(pause: WrenDebugPause) => void> = [];
  const chunks: string[] = [];
  const vm = await createVM({
    thread: "worker",
    stdlib: opts.stdlib ?? false,
    write: (text) => chunks.push(text),
    debug: {
      onPause(pause) {
        const waiter = waiting.shift();
        if (waiter) waiter(pause);
        else stops.push(pause);
      },
    },
  });
  requireFixture(vm.debugger, "debug.test.ts:35: expected vm.debugger").setBreakpoints(breakpoints);
  return {
    vm,
    done: vm.interpret(source, { debug: true, ...(opts.stepInto ? { stepInto: true } : {}) }),
    output: () => chunks.join(""),
    next: () => {
      const stop = stops.shift();
      return stop ? Promise.resolve(stop) : new Promise((resolve) => waiting.push(resolve));
    },
  };
}

const vars = (list: { name: string; type: string; value: string }[]) =>
  Object.fromEntries(list.map((v) => [v.name, `${v.type} ${v.value}`]));

const COUNTER = `class Counter {
  construct new() { _n = 0 }
  add(amount) {
    var before = _n
    _n = _n + amount
    return before
  }
}
var counter = Counter.new()
var names = ["a", "b"]
for (i in 1..2) {
  var got = counter.add(i)
  System.print(got)
}
System.print("done")
`;

describe("breakpoints", () => {
  test("stop before the line, with locals and globals, and continue to the next hit", async () => {
    const s = await debugSession(COUNTER, [12]);
    try {
      const first = await s.next();
      expect(first.reason).toBe("breakpoint");
      expect(first.line).toBe(12);
      expect(first.frames).toHaveLength(1);
      expect(first.frames[0]).toMatchObject({
        function: "(script)",
        module: "main",
        line: 12,
        library: false,
      });
      // `got` is declared by this very line, so it is not in scope yet.
      expect(vars(first.frames[0].variables)).toEqual({ i: "Num 1" });
      expect(vars(first.globals)).toEqual({
        Counter: "Class Counter",
        counter: "Counter instance of Counter",
        names: 'List ["a", "b"]',
      });
      expect(s.output()).toBe("");
      expect(
        requireFixture(s.vm.debugger, "debug.test.ts:89: expected s.vm.debugger").isPaused(),
      ).toBe(true);

      requireFixture(s.vm.debugger, "debug.test.ts:91: expected s.vm.debugger").resume("continue");
      const second = await s.next();
      expect(second.line).toBe(12);
      expect(vars(second.frames[0].variables)).toEqual({ i: "Num 2" });
      expect(s.output()).toBe("0\n");

      requireFixture(s.vm.debugger, "debug.test.ts:97: expected s.vm.debugger").resume("continue");
      expect(await s.done).toBe(0);
      expect(s.output()).toBe("0\n1\ndone\n");
      expect(
        requireFixture(s.vm.debugger, "debug.test.ts:100: expected s.vm.debugger").isPaused(),
      ).toBe(false);
    } finally {
      await s.vm.dispose();
    }
  });

  test("breakpoint edits made while stopped apply on resume", async () => {
    const s = await debugSession(COUNTER, [12]);
    try {
      expect((await s.next()).line).toBe(12);
      requireFixture(s.vm.debugger, "debug.test.ts:110: expected s.vm.debugger").setBreakpoints([
        15,
      ]);
      requireFixture(s.vm.debugger, "debug.test.ts:111: expected s.vm.debugger").resume("continue");
      const stop = await s.next();
      expect(stop.line).toBe(15);
      expect(s.output()).toBe("0\n1\n");
      requireFixture(s.vm.debugger, "debug.test.ts:115: expected s.vm.debugger").resume("continue");
      expect(await s.done).toBe(0);
    } finally {
      await s.vm.dispose();
    }
  });

  test("an interpret without debug ignores breakpoints", async () => {
    const s = await debugSession("System.print(1)", [1]);
    try {
      expect((await s.next()).line).toBe(1);
      requireFixture(s.vm.debugger, "debug.test.ts:126: expected s.vm.debugger").resume("continue");
      expect(await s.done).toBe(0);
      // A REPL line: same VM, same breakpoint, not debugged.
      expect(await s.vm.interpret("System.print(2)")).toBe(0);
      expect(s.output()).toBe("1\n2\n");
    } finally {
      await s.vm.dispose();
    }
  });
});

describe("stepping", () => {
  test("into, over and out follow the caller's lines", async () => {
    const s = await debugSession(COUNTER, [12]);
    const d = () => requireFixture(s.vm.debugger, "debug.test.ts:140: expected s.vm.debugger");
    try {
      await s.next();
      d().resume("stepInto");
      const into = await s.next();
      expect(into.reason).toBe("step");
      expect(into.line).toBe(4);
      expect(into.frames.map((f) => `${f.function}:${String(f.line)}`)).toEqual([
        "add(_):4",
        "(script):12",
      ]);
      expect(vars(into.frames[0].variables)).toEqual({
        this: "Counter instance of Counter",
        amount: "Num 1",
      });

      d().resume("stepOver");
      const over = await s.next();
      expect(over.line).toBe(5);
      expect(vars(over.frames[0].variables).before).toBe("Num 0");

      // Out lands on the caller's next line: the rest of line 12 is not
      // reported again.
      d().resume("stepOut");
      const out = await s.next();
      expect(out.line).toBe(13);
      expect(out.frames).toHaveLength(1);
      expect(vars(out.frames[0].variables)).toEqual({ i: "Num 1", got: "Num 0" });

      // Over a call: stays in the script frame.
      const lines: number[] = [];
      for (let i = 0; i < 4; i++) {
        d().resume("stepOver");
        const stop = await s.next();
        expect(stop.frames).toHaveLength(1);
        lines.push(stop.line);
      }
      expect(lines).toEqual([14, 11, 12, 13]);
      expect(s.output()).toBe("0\n");

      d().resume("continue");
      expect(await s.done).toBe(0);
      expect(s.output()).toBe("0\n1\ndone\n");
    } finally {
      await s.vm.dispose();
    }
  });

  test("an interpret armed as Step Into stops on its first line with no breakpoint", async () => {
    const s = await debugSession("var a = 1\nvar b = a + 1\nSystem.print(b)\n", [], {
      stepInto: true,
    });
    try {
      const first = await s.next();
      expect(first.reason).toBe("step");
      expect(first.line).toBe(1);
      expect(s.output()).toBe("");
      requireFixture(s.vm.debugger, "debug.test.ts:197: expected s.vm.debugger").resume("stepOver");
      expect((await s.next()).line).toBe(2);
      requireFixture(s.vm.debugger, "debug.test.ts:199: expected s.vm.debugger").resume("continue");
      expect(await s.done).toBe(0);
      expect(s.output()).toBe("2\n");
    } finally {
      await s.vm.dispose();
    }
  });

  test("Step Into glue stops on the first line of the program it calls (Wrench's startup)", async () => {
    const program = `class Main {
  static run() {
    var greeting = "hi"
    System.print(greeting)
  }
}
`;
    const s = await debugSession(program, []);
    try {
      expect(await s.done).toBe(0);
      const glue = s.vm.interpret("Main.run()", { library: true, debug: true, stepInto: true });
      const first = await s.next();
      expect(first.reason).toBe("step");
      expect(first.line).toBe(3);
      expect(first.frames[0]).toMatchObject({ function: "run()", line: 3, library: false });
      requireFixture(s.vm.debugger, "debug.test.ts:223: expected s.vm.debugger").resume("stepInto");
      expect((await s.next()).line).toBe(4);
      requireFixture(s.vm.debugger, "debug.test.ts:225: expected s.vm.debugger").resume("continue");
      expect(await glue).toBe(0);
      expect(s.output()).toBe("hi\n");
      // The step belonged to that interpret: the next one runs through.
      expect(await s.vm.interpret("Main.run()", { library: true, debug: true })).toBe(0);
      expect(s.output()).toBe("hi\nhi\n");
    } finally {
      await s.vm.dispose();
    }
  });

  test("stdlib frames are marked as library and stepping passes through them", async () => {
    const source = `var seen = null
var id = Callbacks_.add(Fn.new {|event|
  seen = event["a"]
}, null)
Callbacks_.fireQueue_(0, id, "[{\\"a\\": 7}]", 0)
System.print(seen)
`;
    const s = await debugSession(source, [5], { stdlib: true });
    try {
      expect((await s.next()).line).toBe(5);
      requireFixture(s.vm.debugger, "debug.test.ts:247: expected s.vm.debugger").resume("stepInto");
      const inside = await s.next();
      expect(inside.line).toBe(3);
      const frames = inside.frames.map((f) => ({
        module: f.module,
        library: f.library,
        function: f.function,
      }));
      expect(frames[0]).toEqual({
        module: "main",
        library: false,
        function: "new(_) block argument",
      });
      expect(frames.at(-1)).toEqual({ module: "main", library: false, function: "(script)" });
      expect(
        requireFixture(inside.frames.at(-1), "debug.test.ts:261: expected inside.frames.at(-1)")
          .line,
      ).toBe(5);
      // Between them: the binding runtime's Callbacks_.fireQueue_ (at its bootstrap
      // line) and whatever core code it called.
      const between = frames.slice(1, -1);
      expect(between.length).toBeGreaterThan(0);
      expect(between.every((f) => f.library)).toBe(true);
      expect(
        between.some((f) => f.module === "stdlib" && f.function === "fireQueue_(_,_,_,_)"),
      ).toBe(true);
      expect(vars(inside.frames[0].variables)).toEqual({ event: "Map {1 entry}" });

      requireFixture(s.vm.debugger, "debug.test.ts:272: expected s.vm.debugger").resume("stepOut");
      const back = await s.next();
      expect(back.line).toBe(6);
      expect(vars(back.globals).seen).toBe("Num 7");
      requireFixture(s.vm.debugger, "debug.test.ts:276: expected s.vm.debugger").resume("continue");
      expect(await s.done).toBe(0);
      expect(s.output()).toBe("7\n");
    } finally {
      await s.vm.dispose();
    }
  });

  test("core frames are reported as library code", async () => {
    const s = await debugSession("var doubled = [1, 2].map {|x|\n  return x * 2\n}.toList", [2]);
    try {
      const stop = await s.next();
      expect(stop.frames[0]).toMatchObject({ module: "main", line: 2, library: false });
      expect(stop.frames.at(-1)).toMatchObject({ function: "(script)", module: "main", line: 3 });
      const core = stop.frames.slice(1, -1);
      expect(core.length).toBeGreaterThan(0);
      expect(core.every((f) => f.module === "core" && f.library)).toBe(true);
      requireFixture(s.vm.debugger, "debug.test.ts:293: expected s.vm.debugger").setBreakpoints([]);
      requireFixture(s.vm.debugger, "debug.test.ts:294: expected s.vm.debugger").resume("continue");
      expect(await s.done).toBe(0);
    } finally {
      await s.vm.dispose();
    }
  });
});

describe("earlier interprets", () => {
  test("a closure from an undebugged interpret is not this run's source", async () => {
    const stops: WrenDebugPause[] = [];
    const waiting: Array<(pause: WrenDebugPause) => void> = [];
    const chunks: string[] = [];
    const vm = await createVM({
      thread: "worker",
      write: (text) => chunks.push(text),
      debug: {
        onPause(pause) {
          const waiter = waiting.shift();
          if (waiter) waiter(pause);
          else stops.push(pause);
        },
      },
    });
    const next = () => {
      const stop = stops.shift();
      return stop
        ? Promise.resolve(stop)
        : new Promise<WrenDebugPause>((resolve) => waiting.push(resolve));
    };
    try {
      // Line 2 is the closure body. A later two-line program also has a line 2.
      expect(await vm.interpret('var f = Fn.new {\n  System.print("old")\n}\n')).toBe(0);
      requireFixture(vm.debugger, "debug.test.ts:327: expected vm.debugger").setBreakpoints([2]);
      const done = vm.interpret('f.call()\nSystem.print("new")\n', { debug: true });
      const stop = await next();
      expect(stop.line).toBe(2);
      expect(stop.reason).toBe("breakpoint");
      expect(stop.frames[0]).toMatchObject({
        function: "(script)",
        module: "main",
        line: 2,
        library: false,
      });
      // The old closure ran to completion; its body was not this breakpoint.
      expect(chunks.join("")).toBe("old\n");
      requireFixture(vm.debugger, "debug.test.ts:340: expected vm.debugger").resume("continue");
      expect(await done).toBe(0);
      expect(chunks.join("")).toBe("old\nnew\n");
    } finally {
      await vm.dispose();
    }
  });

  test("step into an earlier closure lands on the next line of this run", async () => {
    const stops: WrenDebugPause[] = [];
    const waiting: Array<(pause: WrenDebugPause) => void> = [];
    const vm = await createVM({
      thread: "worker",
      debug: {
        onPause(pause) {
          const waiter = waiting.shift();
          if (waiter) waiter(pause);
          else stops.push(pause);
        },
      },
    });
    const next = () => {
      const stop = stops.shift();
      return stop
        ? Promise.resolve(stop)
        : new Promise<WrenDebugPause>((resolve) => waiting.push(resolve));
    };
    try {
      expect(await vm.interpret("var f = Fn.new {\n  return 1\n}\n")).toBe(0);
      requireFixture(vm.debugger, "debug.test.ts:369: expected vm.debugger").setBreakpoints([1]);
      const done = vm.interpret("var n = f.call()\nSystem.print(n)\n", { debug: true });
      expect((await next()).line).toBe(1);
      requireFixture(vm.debugger, "debug.test.ts:372: expected vm.debugger").resume("stepInto");
      const into = await next();
      expect(into.reason).toBe("step");
      expect(into.line).toBe(2);
      expect(into.frames[0]).toMatchObject({
        function: "(script)",
        module: "main",
        line: 2,
        library: false,
      });
      requireFixture(vm.debugger, "debug.test.ts:382: expected vm.debugger").resume("continue");
      expect(await done).toBe(0);
    } finally {
      await vm.dispose();
    }
  });

  test("an error in a later interpret keeps that interpret's line numbers", async () => {
    const errors: string[] = [];
    const vm = await createVM({
      thread: "worker",
      onError: (type, module, line, message) =>
        errors.push(`${String(type)} ${module}:${String(line)} ${message}`),
      debug: { onPause: () => {} },
    });
    try {
      expect(await vm.interpret("var kept = 1\n")).toBe(0);
      expect(await vm.interpret('Fiber.abort("boom")', { debug: true })).toBe(2);
      expect(errors).toEqual(["1 :-1 boom", "2 main:1 (script)"]);
    } finally {
      await vm.dispose();
    }
  });
});

describe("pause and stop", () => {
  test("pause stops a runaway loop; dispose ends the stopped program", async () => {
    const started = Promise.withResolvers<undefined>();
    const stops: WrenDebugPause[] = [];
    const stopped = Promise.withResolvers<undefined>();
    const vm = await createVM({
      thread: "worker",
      write: () => {
        started.resolve(undefined);
      },
      debug: {
        onPause(pause) {
          stops.push(pause);
          stopped.resolve(undefined);
        },
      },
    });
    try {
      const done = vm
        .interpret('var n = 0\nSystem.print("go")\nwhile (true) {\n  n = n + 1\n}', { debug: true })
        .catch((e: unknown) => {
          if (!(e instanceof Error)) throw e;
          return e.message;
        });
      await started.promise;
      requireFixture(vm.debugger, "debug.test.ts:426: expected vm.debugger").pause();
      await stopped.promise;
      expect(stops[0].reason).toBe("pause");
      expect([3, 4]).toContain(stops[0].line);
      expect(Number(vars(stops[0].globals).n.split(" ")[1])).toBeGreaterThan(0);
      await vm.dispose();
      expect(await done).toBe("wren: VM disposed");
      expect(vm.alive()).toBe(false);
    } finally {
      await vm.dispose();
    }
  });

  // With no breakpoint the line hook is not installed (it costs a loop 60-90%);
  // the interrupt hook notices a breakpoint set later and installs it.
  test("a breakpoint set while an armed loop runs unhooked stops it", async () => {
    const started = Promise.withResolvers<undefined>();
    const stopped = Promise.withResolvers<WrenDebugPause>();
    const vm = await createVM({
      thread: "worker",
      write: () => {
        started.resolve(undefined);
      },
      debug: {
        onPause: (pause) => {
          stopped.resolve(pause);
        },
      },
    });
    try {
      const done = vm
        .interpret('var n = 0\nSystem.print("go")\nwhile (true) {\n  n = n + 1\n}', { debug: true })
        .catch((e: unknown) => {
          if (!(e instanceof Error)) throw e;
          return e.message;
        });
      await started.promise;
      requireFixture(vm.debugger, "debug.test.ts:454: expected vm.debugger").setBreakpoints([4]);
      const stop = await stopped.promise;
      expect(stop.reason).toBe("breakpoint");
      expect(stop.line).toBe(4);
      await vm.dispose();
      expect(await done).toBe("wren: VM disposed");
    } finally {
      await vm.dispose();
    }
  });

  test("Continue from a pause with no breakpoints runs on unhooked; a second pause still stops", async () => {
    const started = Promise.withResolvers<undefined>();
    const stops: WrenDebugPause[] = [];
    let wake: (() => void) | null = null;
    const vm = await createVM({
      thread: "worker",
      write: () => {
        started.resolve(undefined);
      },
      debug: {
        onPause(pause) {
          stops.push(pause);
          wake?.();
        },
      },
    });
    const nextStop = () => new Promise<void>((resolve) => (wake = resolve));
    try {
      const done = vm
        .interpret('var n = 0\nSystem.print("go")\nwhile (true) {\n  n = n + 1\n}', { debug: true })
        .catch((e: unknown) => {
          if (!(e instanceof Error)) throw e;
          return e.message;
        });
      await started.promise;
      let stop = nextStop();
      requireFixture(vm.debugger, "debug.test.ts:486: expected vm.debugger").pause();
      await stop;
      stop = nextStop();
      requireFixture(vm.debugger, "debug.test.ts:489: expected vm.debugger").resume("continue");
      await new Promise((r) => setTimeout(r, 50));
      requireFixture(vm.debugger, "debug.test.ts:491: expected vm.debugger").pause();
      await stop;
      expect(stops.map((s) => s.reason)).toEqual(["pause", "pause"]);
      const count = (i: number) => Number(vars(stops[i].globals).n.split(" ")[1]);
      expect(count(1)).toBeGreaterThan(count(0));
      await vm.dispose();
      expect(await done).toBe("wren: VM disposed");
    } finally {
      await vm.dispose();
    }
  });

  test("dispose kills an undebugged infinite loop", async () => {
    const started = Promise.withResolvers<undefined>();
    const vm = await createVM({
      thread: "worker",
      write: () => {
        started.resolve(undefined);
      },
      debug: { onPause: () => {} },
    });
    const done = vm
      .interpret('System.print("go")\nwhile (true) {}', { debug: true })
      .catch((e: unknown) => {
        if (!(e instanceof Error)) throw e;
        return e.message;
      });
    await started.promise;
    await vm.dispose();
    expect(await done).toBe("wren: VM disposed");
  });

  test("a pause requested while idle does not stop the next run", async () => {
    const s = await debugSession("System.print(1)", []);
    try {
      expect(await s.done).toBe(0);
      requireFixture(s.vm.debugger, "debug.test.ts:522: expected s.vm.debugger").pause();
      expect(await s.vm.interpret("System.print(2)", { debug: true })).toBe(0);
      expect(s.output()).toBe("1\n2\n");
    } finally {
      await s.vm.dispose();
    }
  });

  test("runtime errors still report through onError while debugging", async () => {
    const errors: string[] = [];
    const vm = await createVM({
      thread: "worker",
      onError: (type, module, line, message) =>
        errors.push(`${String(type)} ${module}:${String(line)} ${message}`),
      debug: { onPause: () => {} },
    });
    try {
      expect(await vm.interpret('var x = 1\nFiber.abort("boom")', { debug: true })).toBe(2);
      expect(errors).toEqual(["1 :-1 boom", "2 main:2 (script)"]);
    } finally {
      await vm.dispose();
    }
  });

  test("stepInto without debug stops nothing (a made app's VM has no debugger)", async () => {
    const stops: WrenDebugPause[] = [];
    const vm = await createVM({ thread: "worker", debug: { onPause: (p) => stops.push(p) } });
    const plain = await createVM({ thread: "worker" });
    try {
      expect(await vm.interpret("var a = 1\nvar b = 2", { stepInto: true })).toBe(0);
      expect(await plain.interpret("var a = 1\nvar b = 2", { stepInto: true })).toBe(0);
      expect(stops).toEqual([]);
    } finally {
      await vm.dispose();
      await plain.dispose();
    }
  });

  test("debugging needs a worker", async () => {
    {
      expect(createVM({ debug: { onPause: () => {} } })).rejects.toThrow("thread");
      await Promise.resolve();
    }
    const vm = await createVM({ thread: "worker" });
    try {
      expect(vm.debugger).toBeUndefined();
      {
        expect(vm.interpret("", { debug: true })).rejects.toThrow("no debugger");
        await Promise.resolve();
      }
    } finally {
      await vm.dispose();
    }
  });
});

describe("values", () => {
  test("variables display without running Wren code", async () => {
    const source = `class Point {
  construct new(x) { _x = x }
  toString { Fiber.abort("toString must not run") }
}
var p = Point.new(1)
var nums = [1, 2.5, -3, 1e21, 0/0, 1/0]
var nested = [[1], "a\\"b\\nc", null, true, Point, Fn.new {}, 1..3]
var map = {"k": 1, "j": 2}
var long = "x" * 300
var many = (1..30).toList
System.print("end")
`;
    const s = await debugSession(source, [11]);
    try {
      const g = vars((await s.next()).globals);
      expect(g.p).toBe("Point instance of Point");
      expect(g.nums).toBe("List [1, 2.5, -3, 1e+21, nan, infinity]");
      expect(g.nested).toBe('List [[1 items], "a\\"b\\nc", null, true, Point, Fn, Range]');
      expect(g.map).toBe("Map {2 entries}");
      expect(g.long).toBe(`String "${"x".repeat(200)}…"`);
      expect(g.many).toBe(`List [${Array.from({ length: 20 }, (_, i) => i + 1).join(", ")}, …]`);
      requireFixture(s.vm.debugger, "debug.test.ts:594: expected s.vm.debugger").resume("continue");
      expect(await s.done).toBe(0);
    } finally {
      await s.vm.dispose();
    }
  });
});

test("attributePause maps worker lines into the caller's numbering", () => {
  const raw: RawDebugPause = {
    reason: "step",
    line: 105,
    frames: [
      { function: "f()", module: "main", line: 105, variables: [] },
      { function: "fire(_,_)", module: "main", line: 42, variables: [] },
      { function: "map(_)", module: "", line: 9, variables: [] },
    ],
    globals: [],
  };
  const pause = attributePause(raw, 100);
  expect(pause.line).toBe(5);
  expect(pause.frames.map((f) => [f.module, f.line, f.library])).toEqual([
    ["main", 5, false],
    ["stdlib", 42, true],
    ["core", 9, true],
  ]);
});
