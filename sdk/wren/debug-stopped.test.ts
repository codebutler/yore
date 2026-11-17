import { promiseFrom } from "../std/promise.ts";
import { required as requireFixture } from "../std/testing/required.ts";
// Executed tests for what a debugger can do while the program is stopped
// (Wrench F18): evaluate in a frame, expand values, set the next statement,
// stop on a runtime error, hot swap in break mode, and debugged glue.
import { describe, expect, test } from "bun:test";
import { createVM, type WrenDebugPause, type WrenVM } from "./index.ts";

type Session = {
  vm: WrenVM;
  output: () => string;
  errors: string[];
  next: () => Promise<WrenDebugPause>;
};

async function session(
  opts: {
    stopOnErrors?: boolean;
    methods?: Record<string, (arg: string) => unknown>;
    binMethods?: Record<string, (arg: Uint8Array) => unknown>;
    stdlib?: boolean;
    library?: string;
  } = {},
): Promise<Session> {
  const stops: WrenDebugPause[] = [];
  const waiting: Array<(pause: WrenDebugPause) => void> = [];
  const chunks: string[] = [];
  const errors: string[] = [];
  const vm = await createVM({
    thread: "worker",
    write: (text) => chunks.push(text),
    onError: (_type, module, line, message) => errors.push(`${module}:${String(line)}: ${message}`),
    ...(opts.methods ? { methods: opts.methods } : {}),
    ...(opts.binMethods ? { binMethods: opts.binMethods } : {}),
    ...(opts.stdlib ? { stdlib: true } : {}),
    ...(opts.library !== undefined ? { library: opts.library } : {}),
    debug: {
      stopOnErrors: opts.stopOnErrors ?? false,
      onPause(pause) {
        const waiter = waiting.shift();
        if (waiter) waiter(pause);
        else stops.push(pause);
      },
    },
  });
  return {
    vm,
    output: () => chunks.join(""),
    errors,
    next: () => {
      const stop = stops.shift();
      return stop ? Promise.resolve(stop) : new Promise((resolve) => waiting.push(resolve));
    },
  };
}

const POINT = `class Point {
  construct new(x, y) {
    _x = x
    _y = y
  }
  x { _x }
  sum(extra) {
    var total = _x + _y
    return total + extra
  }
}
var p = Point.new(1, 2)
var list = [1, [2, 3], {"k": p}]
System.print(p.sum(5))
`;

describe("evaluate in a stopped frame", () => {
  test("locals, parameters, fields, implicit calls and top-level variables", async () => {
    const s = await session();
    try {
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:75: expected s.vm.debugger",
      ).setBreakpoints([9]);
      const done = s.vm.interpret(POINT, { debug: true });
      const stop = await s.next();
      expect(stop.line).toBe(9);
      const d = requireFixture(s.vm.debugger, "debug-stopped.test.ts:79: expected s.vm.debugger");
      // Inside a method a lowercase name that is not a local is a call on
      // `this`, exactly as in the method's own code.
      const value = await d.evaluate("total * 10 + extra + _x + x");
      expect(value).toMatchObject({ ok: true, value: { type: "Num", value: "37" } });
      expect(await d.evaluate("list")).toMatchObject({
        ok: false,
        message: "Point does not implement 'list'.",
      });
      // The caller's frame sees its own scope.
      expect(await d.evaluate("p.x", { frame: 1 })).toMatchObject({ value: { value: "1" } });
      expect(await d.evaluate("_nope")).toEqual({
        ok: false,
        kind: "compile",
        message: "Error at '_nope': Point has no field named '_nope'.",
      });
      expect(await d.evaluate("extra.nope")).toEqual({
        ok: false,
        kind: "runtime",
        message: "Num does not implement 'nope'.",
      });
      // Assigning a local changes the frame's variable.
      expect(await d.evaluate("total = 100", { expression: false })).toMatchObject({ ok: true });
      d.resume("continue");
      expect(await done).toBe(0);
      expect(s.output()).toBe("105\n");
      // Nothing an evaluation did went to onError.
      expect(s.errors).toEqual([]);
    } finally {
      await s.vm.dispose();
    }
  });

  test("a runaway evaluation is ended; the program stays stopped", async () => {
    const s = await session();
    try {
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:115: expected s.vm.debugger",
      ).setBreakpoints([9]);
      const done = s.vm.interpret(POINT, { debug: true });
      await s.next();
      expect(
        await requireFixture(
          s.vm.debugger,
          "debug-stopped.test.ts:118: expected s.vm.debugger",
        ).evaluate("while (true) {}", { expression: false }),
      ).toEqual({
        ok: false,
        kind: "runtime",
        message: "Stopped: the code ran too long.",
      });
      expect(
        await requireFixture(
          s.vm.debugger,
          "debug-stopped.test.ts:123: expected s.vm.debugger",
        ).evaluate("extra"),
      ).toMatchObject({ value: { value: "5" } });
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:124: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await done).toBe(0);
    } finally {
      await s.vm.dispose();
    }
  });

  test("a Break made while the program waits on a host call stops as soon as the call returns", async () => {
    let answer!: (value: string) => void;
    let called!: () => void;
    const parked = new Promise<void>((resolve) => (called = resolve));
    const s = await session({
      methods: {
        wait: () =>
          new Promise<string>((resolve) => {
            answer = resolve;
            called();
          }),
      },
    });
    try {
      // No breakpoint and no step: nothing installs the line hook, so only
      // the call's return reads the Break before the program runs on.
      const done = s.vm.interpret(`var r = RawHost_.call("wait", "")\nSystem.print(r)\nvar n = 1`, {
        debug: true,
      });
      await parked;
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:151: expected s.vm.debugger").pause();
      answer("back");
      const stop = await s.next();
      // Line 1 still: the call returns into it (the assignment to r).
      expect([stop.reason, stop.line]).toEqual(["pause", 1]);
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:156: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await done).toBe(0);
      expect(s.output()).toBe("back\n");
    } finally {
      await s.vm.dispose();
    }
  });

  test("a Break made while the program waits on a binary host call stops as soon as it returns", async () => {
    let answer!: (value: Uint8Array) => void;
    let called!: () => void;
    const parked = new Promise<void>((resolve) => (called = resolve));
    const s = await session({
      binMethods: {
        wait: () =>
          new Promise<Uint8Array>((resolve) => {
            answer = resolve;
            called();
          }),
      },
    });
    try {
      // No breakpoint and no step: nothing installs the line hook, so only
      // the call's return reads the Break before the program runs on.
      const done = s.vm.interpret(
        `var r = RawHost_.callBin("wait", "")\nSystem.print(r)\nvar n = 1`,
        {
          debug: true,
        },
      );
      await parked;
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:187: expected s.vm.debugger").pause();
      answer(new TextEncoder().encode("back"));
      const stop = await s.next();
      // Line 1 still: the call returns into it (the assignment to r).
      expect([stop.reason, stop.line]).toEqual(["pause", 1]);
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:192: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await done).toBe(0);
      expect(s.output()).toBe("back\n");
    } finally {
      await s.vm.dispose();
    }
  });

  test("host methods called while stopped are answered", async () => {
    const s = await session({ methods: { twice: (arg) => String(Number(arg) * 2) } });
    try {
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:203: expected s.vm.debugger",
      ).setBreakpoints([2]);
      const done = s.vm.interpret(`var n = 21\nSystem.print(n)`, { debug: true });
      await s.next();
      expect(
        await requireFixture(
          s.vm.debugger,
          "debug-stopped.test.ts:206: expected s.vm.debugger",
        ).evaluate(`RawHost_.call("twice", n.toString)`),
      ).toMatchObject({
        ok: true,
        value: { value: '"42"' },
      });
      expect(
        await requireFixture(
          s.vm.debugger,
          "debug-stopped.test.ts:210: expected s.vm.debugger",
        ).evaluate(`RawHost_.call("nope", "")`),
      ).toMatchObject({
        ok: true,
        value: { value: '""' },
      });
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:214: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await done).toBe(0);
    } finally {
      await s.vm.dispose();
    }
  });

  test.each([false, true])(
    "a rejected stopped host call is consumed once (binary=%s)",
    async (binary) => {
      const fail = () => {
        return promiseFrom(() => {
          throw new Error("stopped host rejected");
        });
      };
      const s = await session({
        methods: { fail, echo: (arg) => arg },
        binMethods: { fail, echo: (arg) => arg },
      });
      try {
        const hostCall = `Host.${binary ? "callBin" : "call"}`;
        requireFixture(s.vm.debugger, "expected s.vm.debugger").setBreakpoints([2]);
        const done = s.vm.interpret(
          `var n = 21\nSystem.print(n)\nSystem.print(${hostCall}("echo", "resumed"))`,
          { debug: true },
        );
        await s.next();
        const d = requireFixture(s.vm.debugger, "expected s.vm.debugger");
        expect(await d.evaluate(`${hostCall}("fail", "")`)).toEqual({
          ok: false,
          kind: "runtime",
          message: "stopped host rejected",
        });
        expect(await d.evaluate(`${hostCall}("echo", n.toString)`)).toMatchObject({
          ok: true,
          value: { value: '"21"' },
        });
        d.resume("continue");
        expect(await done).toBe(0);
        expect(s.output()).toBe("21\nresumed\n");
        // Evaluation failures belong to their reply, not the running program.
        expect(s.errors).toEqual([]);
      } finally {
        await s.vm.dispose();
      }
    },
  );
});

describe("expanding values", () => {
  test("lists, maps and instance fields, from locals, globals and results", async () => {
    const s = await session();
    try {
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:226: expected s.vm.debugger",
      ).setBreakpoints([9]);
      const done = s.vm.interpret(POINT, { debug: true });
      const stop = await s.next();
      const d = requireFixture(s.vm.debugger, "debug-stopped.test.ts:229: expected s.vm.debugger");
      const globals = stop.globals;
      const listIndex = globals.findIndex((v) => v.name === "list");
      expect(globals[listIndex].children).toBe(3);
      const items = await d.children({ root: { kind: "global", index: listIndex }, path: [] });
      expect(items.map((v) => `${v.name}=${v.value}/${String(v.children)}`)).toEqual([
        "[0]=1/0",
        "[1]=[2, 3]/2",
        "[2]={1 entry}/1",
      ]);
      const entry = await d.children({ root: { kind: "global", index: listIndex }, path: [2] });
      expect(entry).toEqual([
        { name: '"k"', type: "Point", value: "instance of Point", children: 2 },
      ]);
      const fields = await d.children({
        root: { kind: "global", index: listIndex },
        path: [2, 0],
      });
      expect(fields.map((v) => `${v.name}=${v.value}`)).toEqual(["_x=1", "_y=2"]);
      // `this` in the method's frame expands the same way.
      const thisIndex = stop.frames[0].variables.findIndex((v) => v.name === "this");
      expect(
        (await d.children({ root: { kind: "frame", frame: 0, index: thisIndex }, path: [] })).map(
          (v) => v.name,
        ),
      ).toEqual(["_x", "_y"]);
      // An evaluation's result expands too.
      const result = await d.evaluate("[this, 7]");
      expect(result.ok && result.ref).toBeTruthy();
      if (!result.ok || !result.ref) throw new Error("no ref");
      expect((await d.children(result.ref)).map((v) => v.value)).toEqual([
        "instance of Point",
        "7",
      ]);
      d.resume("continue");
      expect(await done).toBe(0);
    } finally {
      await s.vm.dispose();
    }
  });
});

describe("set next statement", () => {
  const LOOP = `var trace = []
var run = Fn.new {
  trace.add(1)
  trace.add(2)
  for (i in 1..2) {
    trace.add(i * 10)
  }
  trace.add(3)
}
run.call()
System.print(trace)
`;

  test("runs lines again, and a new stop reports the new line", async () => {
    const s = await session();
    try {
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:288: expected s.vm.debugger",
      ).setBreakpoints([8]);
      const done = s.vm.interpret(LOOP, { debug: true });
      expect((await s.next()).line).toBe(8);
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:291: expected s.vm.debugger",
      ).setBreakpoints([]);
      expect(
        await requireFixture(
          s.vm.debugger,
          "debug-stopped.test.ts:292: expected s.vm.debugger",
        ).setNextStatement(3),
      ).toBe("moved");
      expect((await s.next()).line).toBe(3);
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:294: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await done).toBe(0);
      expect(s.output()).toBe("[1, 2, 10, 20, 1, 2, 10, 20, 3]\n");
    } finally {
      await s.vm.dispose();
    }
  });

  test("refuses a line inside a loop it is not in, and a line with no statement", async () => {
    const s = await session();
    try {
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:305: expected s.vm.debugger",
      ).setBreakpoints([3]);
      const done = s.vm.interpret(LOOP, { debug: true });
      await s.next();
      expect(
        await requireFixture(
          s.vm.debugger,
          "debug-stopped.test.ts:308: expected s.vm.debugger",
        ).setNextStatement(6),
      ).toBe("out-of-scope");
      expect(
        await requireFixture(
          s.vm.debugger,
          "debug-stopped.test.ts:309: expected s.vm.debugger",
        ).setNextStatement(7),
      ).toBe("no-statement");
      // Another function's line is not this function's statement.
      expect(
        await requireFixture(
          s.vm.debugger,
          "debug-stopped.test.ts:311: expected s.vm.debugger",
        ).setNextStatement(10),
      ).toBe("no-statement");
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:312: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await done).toBe(0);
    } finally {
      await s.vm.dispose();
    }
  });
});

describe("stop on errors", () => {
  test.each([false, true])(
    "a rejected host call stops at its caller and retains the error (binary=%s)",
    async (binary) => {
      const fail = () => {
        return promiseFrom(() => {
          throw new Error("running host rejected");
        });
      };
      const s = await session({
        stopOnErrors: true,
        methods: { fail, echo: (arg) => arg },
        binMethods: { fail, echo: (arg) => arg },
      });
      try {
        const hostCall = `Host.${binary ? "callBin" : "call"}`;
        const done = s.vm.interpret(
          `var n = 21\n${hostCall}("fail", "")\nSystem.print("unreachable")`,
          { debug: true },
        );
        expect(await s.next()).toMatchObject({
          reason: "error",
          line: 2,
          message: "running host rejected",
        });
        // A successful nested host call must not clear the stopped fiber's
        // error when the synchronous error channel is checked.
        expect(
          await requireFixture(s.vm.debugger, "expected s.vm.debugger").evaluate(
            `${hostCall}("echo", "nested")`,
          ),
        ).toMatchObject({
          ok: true,
          value: { value: '"nested"' },
        });
        requireFixture(s.vm.debugger, "expected s.vm.debugger").resume("continue");
        expect(await done).toBe(2);
        expect(s.errors[0]).toBe(":-1: running host rejected");
        expect(s.output()).toBe("");
      } finally {
        await s.vm.dispose();
      }
    },
  );

  const RISKY = `var risky = Fn.new {
  var a = 1
  a = a.nope
  System.print("resumed " + a.toString)
}
risky.call()
System.print("after")
`;

  test("stops at the failing line with the stack intact; Continue lets it unwind", async () => {
    const s = await session({ stopOnErrors: true });
    try {
      const done = s.vm.interpret(RISKY, { debug: true });
      const stop = await s.next();
      expect(stop).toMatchObject({
        reason: "error",
        line: 3,
        message: "Num does not implement 'nope'.",
      });
      expect(stop.frames.map((f) => f.line)).toEqual([3, 6]);
      expect(stop.frames[0].variables).toEqual([
        { name: "a", type: "Num", value: "1", children: 0 },
      ]);
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:344: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await done).toBe(2);
      expect(s.errors[0]).toBe(":-1: Num does not implement 'nope'.");
      expect(s.output()).toBe("");
    } finally {
      await s.vm.dispose();
    }
  });

  test("setting the next statement discards the error", async () => {
    const s = await session({ stopOnErrors: true });
    try {
      const done = s.vm.interpret(RISKY, { debug: true });
      await s.next();
      expect(
        await requireFixture(
          s.vm.debugger,
          "debug-stopped.test.ts:358: expected s.vm.debugger",
        ).setNextStatement(4),
      ).toBe("moved");
      expect(await s.next()).toMatchObject({ reason: "error", line: 4 });
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:360: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await done).toBe(0);
      expect(s.output()).toBe("resumed 1\nafter\n");
      expect(s.errors).toEqual([]);
    } finally {
      await s.vm.dispose();
    }
  });

  test("a caught error does not stop; without the option nothing stops", async () => {
    const s = await session({ stopOnErrors: true });
    try {
      expect(
        await s.vm.interpret(`Fiber.new { 1.nope }.try()\nSystem.print("ok")`, { debug: true }),
      ).toBe(0);
      expect(s.output()).toBe("ok\n");
    } finally {
      await s.vm.dispose();
    }
    const plain = await session();
    try {
      expect(await plain.vm.interpret(RISKY, { debug: true })).toBe(2);
    } finally {
      await plain.vm.dispose();
    }
  });
});

describe("edit and continue in break mode", () => {
  test("a pause after a parked library call enters the next method before stopping", async () => {
    let answer!: (value: string) => void;
    let started!: () => void;
    const parked = new Promise<void>((resolve) => (started = resolve));
    const s = await session({
      stdlib: true,
      library: `class Bridge_ {
  static wait_() { Callbacks_.resume_(Host.callJSON("park.wait", null)) }
}`,
      methods: {
        "park.wait": () =>
          new Promise<string>((resolve) => {
            answer = resolve;
            started();
          }),
      },
    });
    try {
      const old = `class Handler {
  construct new() {}
  run() { System.print("old") }
}`;
      expect(await s.vm.interpret(old + "\nvar h = Handler.new()")).toBe(0);
      const call = s.vm.interpret("Bridge_.wait_()\nh.run()", {
        library: true,
        debug: true,
      });
      await parked;
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:417: expected s.vm.debugger").pause();
      answer("null");
      const stop = await s.next();
      expect([stop.reason, stop.line]).toEqual(["pause", 3]);
      expect(s.output()).toBe("");
      expect(await s.vm.hotSwap(old.replace('"old"', '"new"'), "Handler")).toEqual({
        status: "ok",
      });
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:425: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await call).toBe(0);
      expect(s.output()).toBe("old\n");
      expect(await s.vm.interpret("h.run()", { library: true })).toBe(0);
      expect(s.output()).toBe("old\nnew\n");
    } finally {
      await s.vm.dispose();
    }
  });

  test("a swap while stopped: the frame finishes its old body, the next call runs the new", async () => {
    const s = await session();
    try {
      const program = `class Greeter {
  construct new() {}
  greet() {
    System.print("old")
    System.print("old again")
  }
}
`;
      expect(await s.vm.interpret(program + "var g = Greeter.new()")).toBe(0);
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:447: expected s.vm.debugger",
      ).setBreakpoints([4]);
      // Debugged glue: stops in the program's lines it calls.
      const call = s.vm.interpret("g.greet()", { library: true, debug: true });
      expect((await s.next()).line).toBe(4);
      const swapped = await s.vm.hotSwap(
        program.replace(/"old"/, '"new"').replace(/"old again"/, '"new again"'),
        "Greeter",
      );
      expect(swapped).toEqual({ status: "ok" });
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:456: expected s.vm.debugger",
      ).setBreakpoints([]);
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:457: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await call).toBe(0);
      expect(s.output()).toBe("old\nold again\n");
      expect(await s.vm.interpret("g.greet()", { library: true })).toBe(0);
      expect(s.output()).toBe("old\nold again\nnew\nnew again\n");
    } finally {
      await s.vm.dispose();
    }
  });

  test("set next statement onto the edited body re-runs the edited line", async () => {
    const s = await session();
    try {
      const program = `class Greeter {
  construct new() {}
  greet(name) {
    var greeting = "old " + name
    System.print(greeting)
    return greeting
  }
}
`;
      expect(await s.vm.interpret(program + "var g = Greeter.new()")).toBe(0);
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:480: expected s.vm.debugger",
      ).setBreakpoints([5]);
      const call = s.vm.interpret('System.print("got " + g.greet("x"))', {
        library: true,
        debug: true,
      });
      expect((await s.next()).line).toBe(5);
      // As Wrench does: the swapped class compiles in lines of its own (here
      // 100 lines down), so a line names one body or the other.
      const edited = "\n".repeat(99) + program.replace('"old "', '"new "');
      expect(await s.vm.hotSwap(edited, "Greeter")).toEqual({ status: "ok" });
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:490: expected s.vm.debugger",
      ).setBreakpoints([]);
      expect(
        await requireFixture(
          s.vm.debugger,
          "debug-stopped.test.ts:491: expected s.vm.debugger",
        ).setNextStatement(103),
      ).toBe("moved");
      expect((await s.next()).line).toBe(103);
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:493: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await call).toBe(0);
      expect(s.output()).toBe("new x\ngot new x\n");
    } finally {
      await s.vm.dispose();
    }
  });

  test("a compile error while stopped swaps nothing", async () => {
    const s = await session();
    try {
      const program = `class Greeter {
  construct new() {}
  greet() {
    System.print("old")
  }
}
`;
      expect(await s.vm.interpret(program + "var g = Greeter.new()")).toBe(0);
      requireFixture(
        s.vm.debugger,
        "debug-stopped.test.ts:512: expected s.vm.debugger",
      ).setBreakpoints([4]);
      const call = s.vm.interpret("g.greet()", { library: true, debug: true });
      await s.next();
      const swapped = await s.vm.hotSwap(
        program.replace('System.print("old")', "System.print("),
        "Greeter",
      );
      expect(swapped).toMatchObject({ status: "compile-error", line: 5 });
      requireFixture(s.vm.debugger, "debug-stopped.test.ts:520: expected s.vm.debugger").resume(
        "continue",
      );
      expect(await call).toBe(0);
      expect(s.output()).toBe("old\n");
    } finally {
      await s.vm.dispose();
    }
  });
});
