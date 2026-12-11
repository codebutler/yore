import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { browserMaskJobSchedule } from "./browser-mask-job-scheduler.ts";
import { bindMaskJobScheduler, SkiaMaskJobs } from "./skia-mask-jobs.ts";

test("a stale scheduler release cannot clear a new binding of the same function", async () => {
  const scheduled: Array<() => void> = [];
  const schedule = (run: () => void) => {
    scheduled.push(run);
  };
  const releaseFirst = bindMaskJobScheduler(schedule);
  releaseFirst();
  const releaseSecond = bindMaskJobScheduler(schedule);
  releaseFirst();
  try {
    const done = new SkiaMaskJobs().enqueue(() => Promise.resolve(42), "source");
    expect(scheduled).toHaveLength(1);
    requireFixture(scheduled[0], "Expected scheduled job")();
    expect(await done).toBe(42);
  } finally {
    releaseSecond();
  }
});

function fixture() {
  let time = 0;
  const frames: (() => void)[] = [];
  const queue = new SkiaMaskJobs(
    32,
    2,
    () => time,
    (run) => frames.push(run),
  );
  queue.profiling = true;
  return {
    queue,
    frames,
    cost: (ms: number) => {
      time += ms;
    },
    frame: () => {
      requireFixture(frames.shift(), "skia-mask-jobs.test.ts:22: expected frames.shift()")();
    },
  };
}

test("read starts share the slice budget and return their own asynchronous values", async () => {
  const f = fixture();
  let finish!: (value: Uint8Array) => void;
  const bytes = new Uint8Array([1, 2, 3]);
  const read = f.queue.enqueue(() => {
    f.cost(1.5);
    return new Promise<Uint8Array>((resolve) => (finish = resolve));
  }, "read");
  let sources = 0;
  const jobs = Array.from({ length: 2 }, () =>
    f.queue.enqueue(() => {
      return fixturePromise(() => {
        f.cost(1.5);
        sources++;
      });
    }, "source"),
  );
  f.frame();
  expect(sources).toBe(1);
  expect(f.queue.snapshot().kinds.read).toMatchObject({
    started: 1,
    completed: 0,
    synchronousMs: 1.5,
  });
  f.frame();
  await Promise.all(jobs);
  finish(bytes);
  expect(await read).toBe(bytes);
  expect(f.queue.snapshot().kinds.read.completed).toBe(1);
});

test("cheap masks share a frame while expensive jobs bound synchronous slices", async () => {
  for (const [cost, expected] of [
    [0.01, 32],
    [1.5, 2],
    [5, 1],
  ]) {
    const f = fixture();
    let built = 0;
    const jobs = Array.from({ length: 40 }, () =>
      f.queue.enqueue(() => {
        return fixturePromise(() => {
          f.cost(cost);
          built++;
        });
      }, "source"),
    );
    expect(f.frames).toHaveLength(1);
    f.frame();
    expect(built).toBe(expected);
    expect(f.queue.snapshot().slices[0].maxJobMs).toBeCloseTo(cost, 5);
    expect(f.queue.snapshot().slices[0].stoppedBy).toBe(cost === 0.01 ? "count" : "time");
    while (f.frames.length) f.frame();
    await Promise.all(jobs);
    expect(f.queue.snapshot().kinds.source.completed).toBe(40);
  }
});

test("priority and independent promise settlement survive a failing job", async () => {
  const f = fixture(),
    order: string[] = [];
  let finish!: () => void;
  const pending = f.queue.enqueue(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
        order.push("slow");
      }),
    "source",
  );
  const failure = new Error("bad mask");
  const failed = f.queue.enqueue(() => {
    throw failure;
  }, "source");
  const rejected = failed.then(
    () => null,
    (error: unknown) => error,
  );
  const atlas = f.queue.enqueue(
    () => {
      return fixturePromise(() => {
        order.push("atlas");
      });
    },
    "atlas",
    true,
  );
  f.frame();
  await atlas;
  expect(await rejected).toBe(failure);
  expect(order).toEqual(["atlas", "slow"]);
  expect(f.queue.snapshot().kinds.source).toMatchObject({ started: 2, completed: 0, failed: 1 });
  f.cost(7);
  finish();
  await pending;
  expect(f.queue.snapshot().kinds.source).toMatchObject({ completed: 1, completionMs: 7 });
  expect(f.queue.snapshot().queued).toBe(0);
});

test("stalled frame clocks fall back to a timeout and cannot run a slice twice", async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let timer!: () => void,
    frame!: () => void,
    cancelled = 0,
    built = 0;
  const replacements = {
    requestAnimationFrame: (run: () => void) => {
      frame = run;
      return 7;
    },
    cancelAnimationFrame: (id: number) => {
      expect(id).toBe(7);
      cancelled++;
    },
    setTimeout: (run: () => void, ms: number) => {
      expect(ms).toBe(50);
      timer = run;
      return 9;
    },
    clearTimeout: (id: number) => {
      expect(id).toBe(9);
    },
  };
  for (const [key, value] of Object.entries(replacements)) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  try {
    const queue = new SkiaMaskJobs(32, 2, undefined, browserMaskJobSchedule);
    const done = queue.enqueue(() => {
      return fixturePromise(() => {
        built++;
      });
    }, "source");
    timer();
    frame();
    await done;
    expect(built).toBe(1);
    expect(cancelled).toBe(1);
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("frame-paced jobs yield to a task and race the fallback without running twice", async () => {
  for (const first of ["task", "fallback"] as const) {
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const timers = new Map<number, { run: () => void; ms: number }>();
    let nextId = 1,
      frame!: () => void,
      built = 0;
    const replacements = {
      requestAnimationFrame: (run: () => void) => {
        frame = run;
        return 7;
      },
      cancelAnimationFrame: () => {},
      setTimeout: (run: () => void, ms: number) => {
        const id = nextId++;
        timers.set(id, { run, ms });
        return id;
      },
      clearTimeout: (id: number) => timers.delete(id),
    };
    for (const [key, value] of Object.entries(replacements)) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    try {
      const done = new SkiaMaskJobs(32, 2, undefined, browserMaskJobSchedule).enqueue(() => {
        return fixturePromise(() => {
          built++;
        });
      }, "source");
      const fallback = requireFixture(
        [...timers.values()].find((timer) => timer.ms === 50),
        "skia-mask-jobs.test.ts:191: expected [...timers.values()].find((timer) => timer.ms === 50)",
      ).run;
      frame();
      expect(built).toBe(0);
      const task = requireFixture(
        [...timers.values()].find((timer) => timer.ms === 0),
        "skia-mask-jobs.test.ts:194: expected [...timers.values()].find((timer) => timer.ms === 0)",
      ).run;
      if (first === "task") {
        task();
        fallback();
      } else {
        fallback();
        task();
      }
      await done;
      expect(built).toBe(1);
      expect(timers.size).toBe(0);
    } finally {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  }
});

test("hosts without a frame clock yield without the stalled-clock delay", async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  let timer!: () => void;
  for (const [key, value] of Object.entries({
    requestAnimationFrame: undefined,
    setTimeout: (run: () => void, milliseconds: number) => {
      expect(milliseconds).toBe(0);
      timer = run;
      return 1;
    },
    clearTimeout: () => {},
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  try {
    let ran = false;
    const done = new SkiaMaskJobs(32, 2, undefined, browserMaskJobSchedule).enqueue(() => {
      return fixturePromise(() => {
        ran = true;
        return 42;
      });
    }, "read");
    expect(ran).toBe(false);
    timer();
    expect(await done).toBe(42);
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test("reentrant priority jobs share the drain without scheduling duplicate frames", async () => {
  const f = fixture();
  const order: string[] = [];
  const done: Promise<void>[] = [];
  done.push(
    f.queue.enqueue(() => {
      return fixturePromise(() => {
        order.push("source");
        done.push(
          f.queue.enqueue(() => {
            return fixturePromise(() => {
              order.push("later");
            });
          }, "source"),
        );
        done.push(
          f.queue.enqueue(
            () => {
              return fixturePromise(() => {
                order.push("priority");
              });
            },
            "atlas",
            true,
          ),
        );
        f.cost(1);
      });
    }, "source"),
  );
  f.frame();
  await Promise.all(done);
  expect(order).toEqual(["source", "priority", "later"]);
  expect(f.frames).toHaveLength(0);
  expect(f.queue.snapshot().slices).toHaveLength(1);
});

test("an asynchronous failure does not stall later source jobs", async () => {
  const f = fixture();
  let reject!: (error: unknown) => void;
  const error = new Error("decode failed");
  const result = f.queue
    .enqueue(
      () =>
        new Promise<void>((_, fail) => {
          reject = fail;
        }),
      "source",
    )
    .catch((reason: unknown) => reason);
  let ran = false;
  const next = f.queue.enqueue(() => {
    return fixturePromise(() => {
      ran = true;
    });
  }, "source");
  f.frame();
  await next;
  expect(ran).toBe(true);
  f.cost(8);
  reject(error);
  expect(await result).toBe(error);
  expect(f.queue.snapshot().kinds.source).toMatchObject({
    failed: 1,
    completed: 1,
    completionMs: 8,
  });
});

test("a promoted key's waiting jobs run first, in their order", async () => {
  const f = fixture();
  const ran: string[] = [];
  const job = (name: string, key: string) =>
    f.queue.enqueue(() => fixturePromise(() => void ran.push(name)), "read", false, key);
  const jobs = [job("a", "x"), job("b", "y"), job("c", "z"), job("d", "y")];
  f.queue.promote("y");
  f.frame();
  await Promise.all(jobs);
  expect(ran).toEqual(["b", "d", "a", "c"]);
});

test("soon runs a job at once until the jobs run that way spend a slice budget", async () => {
  const f = fixture();
  let at = 0;
  const now: number[] = [];
  const job = () =>
    f.queue.soon(
      () =>
        fixturePromise(() => {
          f.cost(0.8);
          now.push(++at);
        }),
      "source",
    );
  const jobs = [job(), job(), job(), job()];
  // 0.8 + 0.8 + 0.8 passes the 2 ms budget: the fourth waits for a slice.
  expect(now).toEqual([1, 2, 3]);
  f.frame();
  await Promise.all(jobs);
  expect(now).toEqual([1, 2, 3, 4]);
});

test("jobs promoted between slices keep the order they were promoted in", async () => {
  const f = fixture();
  const ran: string[] = [];
  const jobs = ["a", "b", "c", "d"].map((name) =>
    f.queue.enqueue(() => fixturePromise(() => void ran.push(name)), "read", false, name),
  );
  f.queue.promote("c");
  f.queue.promote("d");
  f.frame();
  await Promise.all(jobs);
  expect(ran).toEqual(["c", "d", "a", "b"]);
});

test("a key promoted again, or never queued, moves nothing; one promoted after a slice moves again", async () => {
  const f = fixture();
  const ran: string[] = [];
  const job = (name: string, key: string) =>
    f.queue.enqueue(
      () =>
        fixturePromise(() => {
          ran.push(name);
          f.cost(1.5);
        }),
      "read",
      false,
      key,
    );
  const jobs = [job("a", "x"), job("b", "y"), job("c", "z"), job("d", "y")];
  f.queue.promote("y");
  f.queue.promote("y");
  f.queue.promote("absent");
  f.queue.promote("z");
  // 1.5 ms a job: the first slice runs two (b, d), leaving c then a.
  f.frame();
  expect(ran).toEqual(["b", "d"]);
  // After the slice the promoted front waits like any job: x goes first.
  f.queue.promote("x");
  f.frame();
  await Promise.all(jobs);
  expect(ran).toEqual(["b", "d", "a", "c"]);
});

test("runNow starts waiting jobs at once, promoted first, within its own budget", async () => {
  const f = fixture();
  const ran: string[] = [];
  const job = (key: string) =>
    f.queue.enqueue(
      () => {
        ran.push(key);
        f.cost(1);
        return Promise.resolve(key);
      },
      "read",
      false,
      key,
    );
  const jobs = ["a", "b", "c", "d"].map(job);
  f.queue.promote("c");
  f.queue.runNow(2);
  // Two jobs fit 2 ms; the promoted one went first, and no frame was needed.
  expect(ran).toEqual(["c", "a"]);
  expect(f.queue.queued).toBe(2);
  f.queue.runNow(0);
  expect(ran).toEqual(["c", "a"]);
  // The slice already scheduled still runs what is left.
  f.frame();
  expect(ran).toEqual(["c", "a", "b", "d"]);
  expect(await Promise.all(jobs)).toEqual(["a", "b", "c", "d"]);
});
