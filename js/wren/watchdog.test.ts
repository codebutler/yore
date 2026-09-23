// The Wren watchdog (Wrench W3): the page-side clock with fake timers, then
// the whole path through a real worker VM and the fork's interrupt hook.
import { describe, expect, test } from "bun:test";
import { createVM, WATCHDOG_MESSAGE, type WrenDebugPause, type WrenVM } from "./index.ts";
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
  return { dog, events, advance: t.advance };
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

describe("watchdog on a worker VM", () => {
  test("End aborts a runaway loop; the VM keeps its state and runs again", async () => {
    const w = await watched(50);
    try {
      expect(await w.vm.interpret("var kept = 42")).toBe(0);
      const flagged = w.nextNotResponding();
      const run = w.vm.interpret("while (true) {}");
      await flagged;
      expect(w.vm.watchdog!.notResponding()).toBe(true);
      w.vm.watchdog!.end();
      expect(await run).toBe(2);
      expect(w.errors).toContain(WATCHDOG_MESSAGE);
      expect(w.responding()).toBe(1);
      expect(await w.vm.interpret("System.print(kept + 1)")).toBe(0);
      expect(w.output()).toBe("43\n");
    } finally {
      w.vm.dispose();
    }
  });

  test("End names the line of the loop it stopped", async () => {
    const frames: number[] = [];
    let fire = () => {};
    const flagged = new Promise<void>((resolve) => (fire = resolve));
    const vm = await createVM({
      thread: "worker",
      onError: (type, module, line) => {
        if (type === 2 && module === "main") frames.push(line);
      },
      watchdog: { budgetMs: 50, onNotResponding: () => fire() },
    });
    try {
      const run = vm.interpret('System.print("start")\nwhile (true) {}');
      await flagged;
      vm.watchdog!.end();
      expect(await run).toBe(2);
      expect(frames).toEqual([2]);
    } finally {
      vm.dispose();
    }
  });

  test("End also reaches a recursion with no loop, and one that catches the abort", async () => {
    const w = await watched(50);
    try {
      let flagged = w.nextNotResponding();
      let run = w.vm.interpret(`
class Deep {
  static fib(n) { n < 2 ? n : fib(n - 1) + fib(n - 2) }
}
Deep.fib(60)`);
      await flagged;
      w.vm.watchdog!.end();
      expect(await run).toBe(2);

      flagged = w.nextNotResponding();
      run = w.vm.interpret(`
while (true) {
  Fiber.new {
    while (true) {}
  }.try()
}`);
      await flagged;
      w.vm.watchdog!.end();
      expect(await run).toBe(2);
      expect(await w.vm.interpret("System.print(1)")).toBe(0);
    } finally {
      w.vm.dispose();
    }
  });

  test("Wait lets it run on, and it is reported again after another budget", async () => {
    const w = await watched(50);
    try {
      let flagged = w.nextNotResponding();
      const run = w.vm.interpret("while (true) {}");
      await flagged;
      const waited = performance.now();
      flagged = w.nextNotResponding();
      w.vm.watchdog!.wait();
      expect(w.vm.watchdog!.notResponding()).toBe(false);
      await flagged;
      expect(performance.now() - waited).toBeGreaterThanOrEqual(45);
      w.vm.watchdog!.end();
      expect(await run).toBe(2);
    } finally {
      w.vm.dispose();
    }
  });

  test("a finite loop under the budget, and a sleeping loop, are never reported", async () => {
    const w = await watched(400);
    let reported = false;
    void w.nextNotResponding().then(() => (reported = true));
    try {
      expect(await w.vm.interpret("var s = 0\nfor (i in 0...20000) s = s + i")).toBe(0);
      // 12 naps of 50 ms: 600 ms in all, but never 400 ms without yielding.
      expect(await w.vm.interpret('for (i in 1..12) Host.call("nap", "50")')).toBe(0);
      expect(reported).toBe(false);
    } finally {
      w.vm.dispose();
    }
  });

  test("a program stopped at a breakpoint longer than the budget is not reported", async () => {
    let paused: (p: WrenDebugPause) => void = () => {};
    const stopped = new Promise<WrenDebugPause>((resolve) => (paused = resolve));
    let reported = false;
    const vm = await createVM({
      thread: "worker",
      debug: { onPause: (p) => paused(p) },
      watchdog: { budgetMs: 50, onNotResponding: () => (reported = true) },
    });
    try {
      vm.debugger!.setBreakpoints([2]);
      const run = vm.interpret("var a = 1\nvar b = 2\n", { debug: true });
      expect((await stopped).line).toBe(2);
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(reported).toBe(false);
      vm.debugger!.resume("continue");
      expect(await run).toBe(0);
      expect(reported).toBe(false);
    } finally {
      vm.dispose();
    }
  });

  test("a debugged run can be Ended too", async () => {
    const w = await watched(50, { debug: true });
    try {
      const flagged = w.nextNotResponding();
      const run = w.vm.interpret("while (true) {}", { debug: true });
      await flagged;
      w.vm.watchdog!.end();
      expect(await run).toBe(2);
    } finally {
      w.vm.dispose();
    }
  });

  test("main-thread VMs refuse a watchdog", async () => {
    await expect(createVM({ watchdog: { onNotResponding: () => {} } })).rejects.toThrow(
      /needs thread: "worker"/,
    );
  });
});
