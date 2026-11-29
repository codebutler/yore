import { required as requireFixture } from "../std/testing/required.ts";
// The Wren watchdog (Wrench W3): the page-side clock with fake timers, then
// the whole path through a real worker VM and the fork's interrupt hook.
import { describe, expect, test } from "bun:test";
import { createVM, WATCHDOG_MESSAGE, type WrenDebugPause, type WrenVM } from "./index.ts";
import { heldClock } from "./held-clock.ts";
import { createWatchdog, type WatchdogTimers } from "./watchdog.ts";

function fakeTimers() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; fn: () => void }>();
  const timers: WatchdogTimers = {
    setTimeout(fn, ms) {
      const id = next++;
      due.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (id) => void due.delete(id as number),
  };
  return {
    timers,
    advance(ms: number) {
      now += ms;
      for (const [id, t] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at > now) continue;
        due.delete(id);
        t.fn();
      }
    },
  };
}

function clock(budgetMs = 100) {
  const t = fakeTimers();
  const events: string[] = [];
  const dog = createWatchdog({
    budgetMs,
    onNotResponding: () => events.push("not responding"),
    onResponding: () => events.push("responding"),
    timers: t.timers,
  });
  return {
    dog,
    events,
    advance: (ms: number) => {
      t.advance(ms);
    },
  };
}

describe("watchdog clock", () => {
  test("fires once when an interpret computes past the budget", () => {
    const { dog, events, advance } = clock();
    dog.interpretStarted();
    advance(99);
    expect(events).toEqual([]);
    advance(1);
    expect(events).toEqual(["not responding"]);
    expect(dog.notResponding()).toBe(true);
    advance(1000);
    expect(events).toEqual(["not responding"]);
  });

  test("a run under the budget never fires", () => {
    const { dog, events, advance } = clock();
    dog.interpretStarted();
    advance(90);
    dog.interpretSettled();
    advance(1000);
    expect(events).toEqual([]);
  });

  test("Wait gives a fresh budget", () => {
    const { dog, events, advance } = clock();
    dog.interpretStarted();
    advance(100);
    dog.wait();
    expect(dog.notResponding()).toBe(false);
    advance(99);
    expect(events).toEqual(["not responding"]);
    advance(1);
    expect(events).toEqual(["not responding", "not responding"]);
  });

  test("time parked in a host call does not count, and each return starts afresh", () => {
    const { dog, events, advance } = clock();
    dog.interpretStarted();
    for (let i = 0; i < 20; i++) {
      advance(60);
      dog.parked();
      advance(10_000); // a dialog the user takes their time over
      dog.unparked();
    }
    expect(events).toEqual([]);
    advance(100);
    expect(events).toEqual(["not responding"]);
  });

  test("a debugger stop is never 'not responding', however long", () => {
    const { dog, events, advance } = clock();
    dog.interpretStarted();
    advance(90);
    dog.debugPaused(true);
    advance(60_000);
    expect(events).toEqual([]);
    dog.debugPaused(false);
    advance(99);
    expect(events).toEqual([]);
    advance(1);
    expect(events).toEqual(["not responding"]);
  });

  test("yielding or finishing ends the spell", () => {
    const { dog, events, advance } = clock();
    dog.interpretStarted();
    advance(100);
    dog.parked();
    expect(events).toEqual(["not responding", "responding"]);
    dog.unparked();
    advance(100);
    dog.interpretSettled();
    expect(events).toEqual(["not responding", "responding", "not responding", "responding"]);
  });

  test("queued interprets each get their own budget", () => {
    const { dog, events, advance } = clock();
    dog.interpretStarted();
    dog.interpretStarted();
    advance(80);
    dog.interpretSettled();
    advance(80);
    expect(events).toEqual([]);
    advance(20);
    expect(events).toEqual(["not responding"]);
  });

  test("disposing a not-responding VM ends the spell", () => {
    const { dog, events, advance } = clock();
    dog.interpretStarted();
    advance(100);
    dog.dispose();
    expect(events).toEqual(["not responding", "responding"]);
    dog.dispose();
    expect(events).toEqual(["not responding", "responding"]);
  });

  test("an idle VM never fires; dispose stops the clock", () => {
    const { dog, events, advance } = clock();
    advance(1000);
    dog.interpretStarted();
    dog.dispose();
    advance(1000);
    expect(events).toEqual([]);
  });
});

type Watched = {
  vm: WrenVM;
  output: () => string;
  errors: string[];
  /** Resolves at the next onNotResponding. */
  nextNotResponding: () => Promise<void>;
  responding: () => number;
};

async function watched(budgetMs: number, extra: { debug?: boolean } = {}): Promise<Watched> {
  const chunks: string[] = [];
  const errors: string[] = [];
  let waiters: Array<() => void> = [];
  let responding = 0;
  const vm = await createVM({
    thread: "worker",
    write: (text) => chunks.push(text),
    onError: (_type, _module, _line, message) => errors.push(message),
    methods: { nap: (ms) => new Promise((resolve) => setTimeout(resolve, Number(ms))) },
    watchdog: {
      budgetMs,
      onNotResponding: () => {
        const ready = waiters;
        waiters = [];
        for (const w of ready) w();
      },
      onResponding: () => responding++,
    },
    ...(extra.debug ? { debug: { onPause: () => {} } } : {}),
  });
  return {
    vm,
    output: () => chunks.join(""),
    errors,
    nextNotResponding: () => new Promise<void>((resolve) => waiters.push(resolve)),
    responding: () => responding,
  };
}

// The watchdog judges wall time, so a starved runner (CI shares its CPUs with
// the e2e emulators and every local agent) makes a short stretch "not
// responding" legitimately: a worker there started a 2 ms interpret 615 ms
// after it was sent. A test that proves something is NOT reported therefore
// holds the clock (held-clock.ts) and asserts the budget's arms and stops;
// no budget, however generous, is safe on wall time (#1182 failed at 2 s).
// The tests below boot a worker VM (~60 ms here; up to 2.9 s cold with
// eight busy loops beside a 2-CPU replica) and then wait out a budget or a
// nap schedule, so they carry more than bun's 5 s default (#1098).
const WORKER_VM_TIMEOUT_MS = 15_000;

describe("watchdog on a worker VM", () => {
  test(
    "End aborts a runaway loop; the VM keeps its state and runs again",
    async () => {
      const w = await watched(50);
      try {
        expect(await w.vm.interpret("var kept = 42")).toBe(0);
        // Counted from here: on a starved runner even that interpret can
        // outlast 50 ms, a spell of its own that has already ended.
        const respondedBefore = w.responding();
        const flagged = w.nextNotResponding();
        const run = w.vm.interpret("while (true) {}");
        await flagged;
        expect(
          requireFixture(
            w.vm.watchdog,
            "watchdog.test.ts:214: expected w.vm.watchdog",
          ).notResponding(),
        ).toBe(true);
        requireFixture(w.vm.watchdog, "watchdog.test.ts:215: expected w.vm.watchdog").end();
        expect(await run).toBe(2);
        expect(w.errors).toContain(WATCHDOG_MESSAGE);
        expect(w.responding() - respondedBefore).toBe(1);
        expect(await w.vm.interpret("System.print(kept + 1)")).toBe(0);
        expect(w.output()).toBe("43\n");
      } finally {
        await w.vm.dispose();
      }
    },
    WORKER_VM_TIMEOUT_MS,
  );

  test(
    "disposing ends a runaway loop through the interrupt hook, so its thread exits promptly",
    async () => {
      // A budget that never runs out: only disposal ends the loop. Once the
      // loop has run long enough to be optimized, Bun's terminate() alone
      // left the thread spinning for 2-5 s idle (30 s and more under load):
      // the optimized interpreter loop and the hook's small poll function
      // give JavaScriptCore no point to stop it at. Disposal ends the script
      // through the hook first; the thread then exits in milliseconds.
      const w = await watched(600_000);
      const printed = new Promise<void>((resolve) => {
        const poll = (): void => {
          if (w.output().includes("spinning")) resolve();
          else setTimeout(poll, 5);
        };
        poll();
      });
      void w.vm.interpret('System.print("spinning")\nwhile (true) {}').catch(() => {});
      await printed;
      // Let the loop warm up: a fresh one still ends at once without the fix.
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      const exited = await Promise.race([
        w.vm.dispose().then(() => "exited"),
        new Promise<string>((resolve) =>
          setTimeout(() => {
            resolve("still running");
          }, 1_500),
        ),
      ]);
      expect(exited).toBe("exited");
    },
    WORKER_VM_TIMEOUT_MS,
  );

  test(
    "End names the line of the loop it stopped",
    async () => {
      const frames: number[] = [];
      let fire = () => {};
      const flagged = new Promise<void>((resolve) => (fire = resolve));
      const vm = await createVM({
        thread: "worker",
        onError: (type, module, line) => {
          if (type === 2 && module === "main") frames.push(line);
        },
        watchdog: {
          budgetMs: 50,
          onNotResponding: () => {
            fire();
          },
        },
      });
      try {
        const run = vm.interpret('System.print("start")\nwhile (true) {}');
        await flagged;
        requireFixture(vm.watchdog, "watchdog.test.ts:244: expected vm.watchdog").end();
        expect(await run).toBe(2);
        expect(frames).toEqual([2]);
      } finally {
        await vm.dispose();
      }
    },
    WORKER_VM_TIMEOUT_MS,
  );

  test(
    "End also reaches a recursion with no loop, and one that catches the abort",
    async () => {
      const w = await watched(50);
      try {
        let flagged = w.nextNotResponding();
        let run = w.vm.interpret(`
class Deep {
  static fib(n) { n < 2 ? n : fib(n - 1) + fib(n - 2) }
}
Deep.fib(60)`);
        await flagged;
        requireFixture(w.vm.watchdog, "watchdog.test.ts:266: expected w.vm.watchdog").end();
        expect(await run).toBe(2);

        flagged = w.nextNotResponding();
        run = w.vm.interpret(`
while (true) {
  Fiber.new {
    while (true) {}
  }.try()
}`);
        await flagged;
        requireFixture(w.vm.watchdog, "watchdog.test.ts:277: expected w.vm.watchdog").end();
        expect(await run).toBe(2);
        expect(await w.vm.interpret("System.print(1)")).toBe(0);
      } finally {
        await w.vm.dispose();
      }
    },
    WORKER_VM_TIMEOUT_MS,
  );

  test(
    "Wait lets it run on, and it is reported again after another budget",
    async () => {
      const w = await watched(50);
      try {
        let flagged = w.nextNotResponding();
        const run = w.vm.interpret("while (true) {}");
        await flagged;
        const waited = performance.now();
        flagged = w.nextNotResponding();
        requireFixture(w.vm.watchdog, "watchdog.test.ts:297: expected w.vm.watchdog").wait();
        expect(
          requireFixture(
            w.vm.watchdog,
            "watchdog.test.ts:298: expected w.vm.watchdog",
          ).notResponding(),
        ).toBe(false);
        await flagged;
        expect(performance.now() - waited).toBeGreaterThanOrEqual(45);
        requireFixture(w.vm.watchdog, "watchdog.test.ts:301: expected w.vm.watchdog").end();
        expect(await run).toBe(2);
      } finally {
        await w.vm.dispose();
      }
    },
    WORKER_VM_TIMEOUT_MS,
  );

  test(
    "a finite loop, and a sleeping loop, are never reported: every yield ends the budget",
    async () => {
      const clock = heldClock();
      const { events } = clock;
      let reported = false;
      // What the budget was while each nap ran: parked on the host, none.
      const armedDuringNaps: Array<number | null> = [];
      const vm = await createVM({
        thread: "worker",
        methods: {
          nap: (ms) => {
            armedDuringNaps.push(clock.armedMs());
            return new Promise((resolve) => setTimeout(resolve, Number(ms)));
          },
        },
        watchdog: { budgetMs: 400, timers: clock.timers, onNotResponding: () => (reported = true) },
      });
      try {
        expect(await vm.interpret("var s = 0\nfor (i in 0...20000) s = s + i")).toBe(0);
        expect(events).toEqual(["clock armed", "clock stopped"]);
        events.length = 0;
        // Each nap parks the VM on a host call: the budget stops, and the
        // return starts a fresh one. However long the naps add up to, no
        // stretch runs without yielding.
        expect(await vm.interpret('for (i in 1..12) Host.call("nap", "1")')).toBe(0);
        const perNap = ["clock stopped", "clock armed"];
        expect(events).toEqual([
          "clock armed",
          ...Array.from({ length: 12 }, () => perNap).flat(),
          "clock stopped",
        ]);
        expect(armedDuringNaps).toEqual(Array.from({ length: 12 }, () => null));
        expect(clock.armedMs()).toBeNull();
        expect(reported).toBe(false);
      } finally {
        await vm.dispose();
      }
    },
    WORKER_VM_TIMEOUT_MS,
  );

  test(
    "a program stopped at a breakpoint is never reported: the stop ends its budget",
    async () => {
      const clock = heldClock();
      let paused: (p: WrenDebugPause) => void = () => {};
      const stopped = new Promise<WrenDebugPause>((resolve) => (paused = resolve));
      let reported = false;
      const vm = await createVM({
        thread: "worker",
        debug: {
          onPause: (p) => {
            paused(p);
          },
        },
        watchdog: { budgetMs: 50, timers: clock.timers, onNotResponding: () => (reported = true) },
      });
      try {
        requireFixture(vm.debugger, "watchdog.test.ts:365: expected vm.debugger").setBreakpoints([
          2,
        ]);
        const run = vm.interpret("var a = 1\nvar b = 2\n", { debug: true });
        expect((await stopped).line).toBe(2);
        // Stopping ended the stretch: no budget runs while the program is
        // stopped, so a stop of any length cannot be reported.
        expect(clock.events).toEqual(["clock armed", "clock stopped"]);
        expect(clock.armedMs()).toBeNull();
        requireFixture(vm.debugger, "watchdog.test.ts:372: expected vm.debugger").resume(
          "continue",
        );
        expect(await run).toBe(0);
        // Resuming started a fresh budget, and finishing stopped it.
        expect(clock.events).toEqual([
          "clock armed",
          "clock stopped",
          "clock armed",
          "clock stopped",
        ]);
        expect(reported).toBe(false);
      } finally {
        await vm.dispose();
      }
    },
    WORKER_VM_TIMEOUT_MS,
  );

  test(
    "a debugged run can be Ended too",
    async () => {
      const w = await watched(50, { debug: true });
      try {
        const flagged = w.nextNotResponding();
        const run = w.vm.interpret("while (true) {}", { debug: true });
        await flagged;
        requireFixture(w.vm.watchdog, "watchdog.test.ts:397: expected w.vm.watchdog").end();
        expect(await run).toBe(2);
      } finally {
        await w.vm.dispose();
      }
    },
    WORKER_VM_TIMEOUT_MS,
  );

  test("main-thread VMs refuse a watchdog", async () => {
    {
      expect(createVM({ watchdog: { onNotResponding: () => {} } })).rejects.toThrow(
        /needs thread: "worker"/,
      );
      await Promise.resolve();
    }
  });
});
