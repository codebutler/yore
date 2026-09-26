// Edit and continue on the real VM: WrenVM.hotSwap over the fork's
// wrenReplaceMethods, plus the pure rename/result helpers.

import { describe, expect, test } from "bun:test";
import { createVM } from "./index.ts";
import { renameClassDeclaration, swapResult } from "./hot-swap.ts";
import { wdbg } from "./watchdog-debug.ts";
import type { WatchdogTimers } from "./watchdog.ts";

// `YORE_WREN_WATCHDOG_DEBUG=1 bun test sdk/wren/hot-swap.test.ts` turns on
// yore.wren.watchdogDebug (Bun has no localStorage), which logs the watchdog
// test's whole timeline: every clock transition, and when the worker ran each
// timed interpret.
if (process.env.YORE_WREN_WATCHDOG_DEBUG === "1" && !("localStorage" in globalThis)) {
  Object.assign(globalThis, {
    localStorage: { getItem: (key: string) => (key === "yore.wren.watchdogDebug" ? "1" : null) },
  });
}

describe("renameClassDeclaration", () => {
  test("renames the declaration and keeps every line", () => {
    const source = "\n\nclass Form1 is Form {\n  go() { Form1.x }\n}\n";
    const renamed = renameClassDeclaration(source, "Form1", "Form1__Swap1");
    expect(renamed).toBe("\n\nclass Form1__Swap1 is Form {\n  go() { Form1.x }\n}\n");
  });

  test("skips comments and attribute strings before the declaration", () => {
    const source =
      '// class Form1 is old\n/* class Form1 /* nested */ */\n#doc = "class Form1"\nclass Form1 {}';
    expect(renameClassDeclaration(source, "Form1", "T")).toBe(
      '// class Form1 is old\n/* class Form1 /* nested */ */\n#doc = "class Form1"\nclass T {}',
    );
  });

  test("null when the first class is another one, or there is none", () => {
    expect(renameClassDeclaration("class Other {}\nclass Form1 {}", "Form1", "T")).toBeNull();
    expect(renameClassDeclaration("var x = 1", "Form1", "T")).toBeNull();
    expect(renameClassDeclaration("class Form10 {}", "Form1", "T")).toBeNull();
    expect(renameClassDeclaration("subclass Form1 {}", "Form1", "T")).toBeNull();
  });
});

describe("swapResult", () => {
  test("maps the fork's codes", () => {
    expect(swapResult(0, "")).toEqual({ status: "ok" });
    expect(swapResult(4, "_count")).toEqual({
      status: "restart-required",
      reason: "fields-changed",
      detail: "_count",
    });
    expect(swapResult(3, "")).toEqual({
      status: "restart-required",
      reason: "superclass-changed",
      detail: null,
    });
    expect(() => swapResult(99, "")).toThrow();
  });
});

// A form-shaped program: a class, an instance of a subclass declared after it
// (as Wrench's boot line does), and state in a field and a static field.
const PROGRAM = [
  "class Counter {", //                  1
  "  construct new() { _n = 0 }", //     2
  "  n { _n }", //                       3
  "  bump() { _n = _n + 1 }", //         4
  '  label { "old" }', //                5
  "  static hits { __hits }", //         6
  "  static hit() { __hits = (__hits || 0) + 1 }", // 7
  "}", //                                8
].join("\n");

/** `lines` placed at program line `start` (1-based). */
function at(start: number, lines: string[]): string {
  return "\n".repeat(start - 1) + lines.join("\n");
}

function counter(body: string[]): string {
  return at(1, ["class Counter {", "  construct new() { _n = 0 }", ...body, "}"]);
}

const KEEP = [
  "  n { _n }",
  "  static hits { __hits }",
  "  static hit() { __hits = (__hits || 0) + 1 }",
];

async function boot(thread: "main" | "worker") {
  const out: string[] = [];
  const errors: string[] = [];
  const vm = await createVM({
    thread,
    write: (text) => out.push(text),
    onError: (type, module, line, message) => errors.push(`${type} ${module}:${line} ${message}`),
  });
  expect(await vm.interpret(PROGRAM)).toBe(0);
  const glue = [
    "class Counter__Run_ is Counter {",
    "  construct new() { super() }",
    "}",
    "var C = Counter__Run_.new()",
    "C.bump()",
    "Counter.hit()",
  ].join("\n");
  expect(await vm.interpret(glue, { library: true })).toBe(0);
  const print = async (expr: string) => {
    out.length = 0;
    expect(await vm.interpret(`System.print(${expr})`, { library: true })).toBe(0);
    return out.join("").trimEnd();
  };
  return { vm, out, errors, print };
}

async function withVM(
  thread: "main" | "worker",
  run: (t: Awaited<ReturnType<typeof boot>>) => Promise<void>,
) {
  const t = await boot(thread);
  try {
    await run(t);
  } finally {
    t.vm.dispose();
  }
}

describe("library interprets", () => {
  test("glue leaves the program the source that user lines belong to", async () => {
    const errors: string[] = [];
    const vm = await createVM({
      onError: (type, module, line, message) => errors.push(`${type} ${module}:${line} ${message}`),
    });
    try {
      expect(await vm.interpret('class K {\n  static f() {\n    Fiber.abort("x")\n  }\n}')).toBe(0);
      expect(await vm.interpret("K.f()", { library: true })).toBe(2);
      expect(await vm.interpret("K.f()", { library: true })).toBe(2);
      expect(errors.filter((e) => e.startsWith("2 main:"))).toEqual([
        "2 main:3 f()",
        "2 main:3 f()",
      ]);
      await expect(vm.interpret("K.f()", { library: true, debug: true })).rejects.toThrow();
    } finally {
      vm.dispose();
    }
  });
});

describe("hotSwap on the real VM", () => {
  for (const thread of ["main", "worker"] as const) {
    test(`${thread}: new bodies, same state, subclass instance included`, async () => {
      await withVM(thread, async ({ vm, print }) => {
        const swapped = counter([...KEEP, "  bump() { _n = _n + 10 }", '  label { "new" }']);
        expect(await vm.hotSwap(swapped, "Counter")).toEqual({ status: "ok" });
        expect(await print("C.label")).toBe("new");
        expect(await print("C.n")).toBe("1");
        expect(await vm.interpret("C.bump()", { library: true })).toBe(0);
        expect(await print("C.n")).toBe("11");
        expect(await print("Counter.hits")).toBe("1");
      });
    });
  }

  test("an added method is callable at once", async () => {
    await withVM("main", async ({ vm, print }) => {
      const swapped = counter([
        ...KEEP,
        "  bump() { _n = _n + 1 }",
        '  label { "old" }',
        '  greet() { "hi %(_n)" }',
      ]);
      expect(await vm.hotSwap(swapped, "Counter")).toEqual({ status: "ok" });
      expect(await print("C.greet()")).toBe("hi 1");
    });
  });

  test("a compile error swaps nothing and reports the program's line", async () => {
    await withVM("main", async ({ vm, print, errors }) => {
      const broken = counter([...KEEP, "  bump() { _n = _n + }", '  label { "new" }']);
      const result = await vm.hotSwap(broken, "Counter");
      expect(result).toMatchObject({ status: "compile-error", line: 6 });
      expect(await print("C.label")).toBe("old");
      // The records came back in the result, not through onError.
      expect(errors).toEqual([]);
    });
  });

  test("a runtime error in a swapped method blames the program's line", async () => {
    await withVM("worker", async ({ vm, errors }) => {
      const swapped = counter([
        ...KEEP,
        "  bump() {", //                            6
        '    Fiber.abort("boom")', //               7
        "  }",
        '  label { "old" }',
      ]);
      expect(await vm.hotSwap(swapped, "Counter")).toEqual({ status: "ok" });
      expect(await vm.interpret("C.bump()", { library: true })).toBe(2);
      // The glue's (script) frame is library; the method's frame is line 7.
      expect(errors.filter((e) => e.startsWith("2 main:"))).toEqual(["2 main:7 bump()"]);
    });
  });

  test("a swapped static method blames the program's line", async () => {
    await withVM("main", async ({ vm, errors }) => {
      const swapped = counter([
        "  n { _n }",
        "  static hits { __hits }",
        '  static hit() { Fiber.abort("static") }', // 5
        "  bump() { _n = _n + 1 }",
        '  label { "old" }',
      ]);
      expect(await vm.hotSwap(swapped, "Counter")).toEqual({ status: "ok" });
      expect(await vm.interpret("Counter.hit()", { library: true })).toBe(2);
      expect(errors.filter((e) => e.startsWith("2 main:"))).toEqual(["2 main:5 hit()"]);
    });
  });

  test("restart-required edits change nothing", async () => {
    await withVM("main", async ({ vm, print }) => {
      const field = counter([...KEEP, "  bump() { _m = 1 }", '  label { "new" }']);
      expect(await vm.hotSwap(field, "Counter")).toEqual({
        status: "restart-required",
        reason: "fields-changed",
        detail: "_m",
      });
      const arity = counter([...KEEP, "  bump(by) { _n = _n + by }", '  label { "new" }']);
      expect(await vm.hotSwap(arity, "Counter")).toEqual({
        status: "restart-required",
        reason: "method-removed",
        detail: "bump()",
      });
      const parent = at(1, ["class Counter is Counter__Run_ {", "}"]);
      expect(await vm.hotSwap(parent, "Counter")).toMatchObject({
        status: "restart-required",
        reason: "superclass-changed",
      });
      expect(await print("C.label")).toBe("old");
    });
  });

  test("a source that does not declare the class is a compile error", async () => {
    await withVM("main", async ({ vm }) => {
      expect(await vm.hotSwap("class Other {}", "Counter")).toMatchObject({
        status: "compile-error",
        line: null,
      });
    });
  });

  test("waits for a running interpret: a call in flight keeps the old body", async () => {
    await withVM("worker", async ({ vm, out }) => {
      out.length = 0;
      const running = vm.interpret(
        "System.print(C.label)\nfor (i in 0...200000) {}\nSystem.print(C.label)",
        { library: true },
      );
      const swapped = counter([...KEEP, "  bump() { _n = _n + 1 }", '  label { "new" }']);
      const swap = vm.hotSwap(swapped, "Counter");
      expect(await running).toBe(0);
      expect(await swap).toEqual({ status: "ok" });
      expect(out.join("")).toBe("old\nold\n");
    });
  });

  test("ten swaps then dispose", async () => {
    const t = await boot("worker");
    for (let i = 0; i < 10; i++) {
      const swapped = counter([...KEEP, "  bump() { _n = _n + 1 }", `  label { "v${i}" }`]);
      expect(await t.vm.hotSwap(swapped, "Counter")).toEqual({ status: "ok" });
    }
    expect(await t.print("C.label")).toBe("v9");
    t.vm.dispose();
    expect(t.vm.alive()).toBe(false);
    await expect(t.vm.hotSwap(PROGRAM, "Counter")).rejects.toThrow("disposed");
  });
});

describe("hotSwap with the watchdog", () => {
  // The budget runs on a clock the test holds, so it runs out when the test
  // says so and never because a loaded runner was slow. On real timers (150 ms)
  // this test failed 4 of 15 failed CI jobs: a trivial timed interpret (the
  // first compile, the quick swap, the final print) outlasted the budget. The
  // yore.wren.watchdogDebug trace showed why on a 1-CPU container: the worker
  // ran it in under a millisecond but STARTED it 87 ms after it was sent, and
  // the budget's own timer fired 50 ms late. Nothing in the watchdog was wrong;
  // it measured wall time on a starved machine. What this test proves is the
  // accounting, so it asserts the clock's arm/stop sequence instead. The real
  // timer path is watchdog.test.ts's "watchdog on a worker VM".
  function heldClock() {
    const events: string[] = [];
    let armed: { fn: () => void; ms: number } | null = null;
    const timers: WatchdogTimers = {
      setTimeout(fn, ms) {
        events.push("clock armed");
        armed = { fn, ms };
        return armed;
      },
      clearTimeout(handle) {
        events.push("clock stopped");
        if (handle === armed) armed = null;
      },
    };
    return {
      events,
      timers,
      armedMs: () => armed?.ms ?? null,
      /** The armed budget runs out now. */
      expire() {
        const due = armed;
        armed = null;
        if (!due) throw new Error("no budget is armed");
        due.fn();
      },
    };
  }

  test("a swap waits behind a spinning handler without being charged for it; End frees it and the swap lands on a fresh budget", async () => {
    const clock = heldClock();
    const { events } = clock;
    let control: { end(): void } | null = null;
    const errors: string[] = [];
    const out: string[] = [];
    const vm = await createVM({
      thread: "worker",
      write: (text) => out.push(text),
      onError: (_type, _module, _line, message) => errors.push(message),
      watchdog: {
        budgetMs: 150,
        timers: clock.timers,
        onNotResponding(c) {
          events.push("not responding");
          control = c;
        },
        onResponding: () => events.push("responding"),
      },
    });
    const STRETCH = ["clock armed", "clock stopped"];
    try {
      expect(await vm.interpret(PROGRAM)).toBe(0);
      expect(await vm.interpret("var C = Counter.new()", { library: true })).toBe(0);
      // A swap on an idle VM is one stretch of its own (its compile), ended
      // when it settles: nothing is left running.
      const quick = counter([...KEEP, "  bump() { _n = _n + 1 }", '  label { "quick" }']);
      expect(await vm.hotSwap(quick, "Counter")).toEqual({ status: "ok" });
      expect(events).toEqual([...STRETCH, ...STRETCH, ...STRETCH]);
      expect(clock.armedMs()).toBeNull();
      events.length = 0;

      const spinning = vm.interpret("while (true) {}", { library: true });
      const swapped = counter([...KEEP, "  bump() { _n = _n + 1 }", '  label { "after" }']);
      const swap = vm.hotSwap(swapped, "Counter");
      // Only the handler's budget runs: the swap queued behind it has none.
      expect(events).toEqual(["clock armed"]);
      expect(clock.armedMs()).toBe(150);
      clock.expire();
      expect(events).toEqual(["clock armed", "not responding"]);
      wdbg("test: End");
      control!.end();
      expect(await spinning).toBe(2);
      wdbg("test: spinning handler settled");
      // End ended the spell before the swap ran anything.
      expect(events).toEqual(["clock armed", "not responding", "responding"]);
      expect(await swap).toEqual({ status: "ok" });
      wdbg("test: swap settled", JSON.stringify(events));
      // The swap's compile got a fresh budget, armed after the spell ended and
      // stopped when it settled: its wait behind the handler was not charged.
      expect(events).toEqual(["clock armed", "not responding", "responding", ...STRETCH]);
      expect(clock.armedMs()).toBeNull();

      out.length = 0;
      expect(await vm.interpret("System.print(C.label)", { library: true })).toBe(0);
      expect(out.join("")).toBe("after\n");
      expect(errors.some((m) => m.startsWith("Ended"))).toBe(true);
    } finally {
      vm.dispose();
    }
  });
});
