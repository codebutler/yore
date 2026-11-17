import { required as requireFixture, requiredProperty } from "../../std/testing/required.ts";
import { describe, expect, test } from "bun:test";
import { createTestVM, deferred, tick, until } from "../test-vm.ts";
import type { HostBindings } from "./dispatch.ts";
import { defineService, implement, method, type WrenCallback } from "./index.ts";
import { emitWren, reachable } from "./emit-wren.ts";
import { t } from "./types.ts";
import type { EngineDebugger } from "../types.ts";
import { createVM, WATCHDOG_MESSAGE } from "../index.ts";

const Probe = defineService("CallerProbe", {
  description: "Records the caller seen by a block's host calls.",
  methods: {
    keep: method({ fn: t.fn({}) }, t.void, "Keep a block."),
    see: method({ name: t.string }, t.void, "Record its owner."),
    wait: method({}, t.void, "Park a host call."),
  },
});

const IsolationProbe = defineService("IsolationProbe", {
  description: "A callback fired while a host reply is parked.",
  methods: {
    keep: method({ fn: t.fn({}) }, t.void, "Keep a block."),
    wait: method({}, t.string, "Wait for a host reply."),
  },
});

test("watchdog End sweeps an early block's due callbacks", async () => {
  const blocks: WrenCallback<Record<string, never>>[] = [];
  const waiting = deferred<undefined>();
  const flagged = deferred<undefined>();
  const output: string[] = [];
  const errors: string[] = [];
  const settledRuns: number[] = [];
  let bindings: HostBindings | null = null;
  const vm = await createVM({
    thread: "worker",
    stdlib: true,
    library: emitWren(reachable([Probe])),
    write: (text) => output.push(text),
    onError: (_type, _module, _line, message) => errors.push(message),
    watchdog: {
      budgetMs: 50,
      onNotResponding: () => {
        flagged.resolve(undefined);
      },
    },
    hosts: {
      bindings: [
        implement(Probe, {
          keep: ({ fn }) => void blocks.push(fn),
          see: () => {},
          wait: () => waiting.promise,
        }),
      ],
      onBindings: (value) => void (bindings = value),
      onBlockSettled: ({ run }) => {
        if (run !== null) settledRuns.push(run);
      },
    },
  });
  try {
    const rc = await vm.interpret(`CallerProbe.keep {
  while (true) {}
}
CallerProbe.keep { System.print("due after End") }
CallerProbe.keep { CallerProbe.wait() }`);
    expect(errors).toEqual([]);
    expect(rc).toBe(0);
    requireFixture(blocks[2], "fixture entry")({});
    await until(
      () => requireFixture<HostBindings>(bindings, "host bindings").parked(),
      "the VM parks in its host call",
    );
    expect(requireFixture<HostBindings>(bindings, "host bindings").parked()).toBe(true);
    requireFixture(blocks[0], "fixture entry")({});
    requireFixture(blocks[1], "fixture entry")({});
    await flagged.promise;
    requireFixture(vm.watchdog, "VM watchdog").end();
    await until(
      () => output.join("").includes("due after End"),
      "the program prints due after End",
    );
    expect(errors.filter((message) => message === WATCHDOG_MESSAGE)).toEqual([WATCHDOG_MESSAGE]);
    expect(output.join("")).toContain("due after End");
    await until(() => settledRuns.length === 3, "each fired invocation settles after End");
    expect(settledRuns.slice().sort((a, b) => a - b)).toEqual([1, 2, 3]);
  } finally {
    waiting.resolve(undefined);
    await vm.dispose();
  }
}, 15_000);

test("a callback fired by a worker host call does not block the host answer", async () => {
  const Clock = defineService("CallerClock", {
    description: "A timer and a painted frame.",
    methods: {
      tick: method({ fn: t.fn({}, { coalesce: {} }) }, t.void, "Keep a repeating tick."),
      paint: method({ fn: t.fn({}) }, t.void, "Keep a paint block."),
      refresh: method({}, t.void, "Ask the canvas to paint."),
    },
  });
  let tickBlock: WrenCallback<Record<string, never>> | null = null;
  let paintBlock: WrenCallback<Record<string, never>> | null = null;
  const settled: number[] = [];
  const vm = await createTestVM({
    thread: "worker",
    stdlib: true,
    library: emitWren(reachable([Clock])),
    hosts: {
      bindings: [
        implement(Clock, {
          tick: ({ fn }) => void (tickBlock = fn),
          paint: ({ fn }) => void (paintBlock = fn),
          refresh: () => {
            requireFixture<WrenCallback<Record<string, never>>>(
              paintBlock,
              "caller.test.ts:98: expected paintBlock",
            )({});
          },
        }),
      ],
      onBlockSettled: ({ id }) => void settled.push(id),
    },
  });
  try {
    expect(
      await vm.interpret(`CallerClock.paint { System.print("paint") }
CallerClock.tick {
  CallerClock.refresh()
  System.print("tick")
}`),
    ).toBe(0);
    requireFixture<WrenCallback<Record<string, never>>>(tickBlock, "callback")({});
    await until(() => settled.length >= 2, "2 blocks settle");
    expect(settled).toHaveLength(2);
    requireFixture<WrenCallback<Record<string, never>>>(tickBlock, "callback")({});
    await until(() => settled.length >= 4, "4 blocks settle");
    expect(settled).toHaveLength(4);
    expect(vm.output()).toBe("tick\npaint\ntick\npaint\n");
  } finally {
    await vm.dispose();
  }
});

test("the debugger stops on an early block error under a waiting handler's try", async () => {
  const blocks: WrenCallback<Record<string, never>>[] = [];
  const waiting = deferred<string>();
  const stopped = deferred<{ reason: string; line: number }>();
  let bindings: HostBindings | null = null;
  const vm = await createTestVM({
    thread: "worker",
    stdlib: true,
    library: emitWren(reachable([IsolationProbe])),
    debug: {
      stopOnErrors: true,
      blocks: {},
      onPause: (pause) => {
        stopped.resolve(pause);
      },
    },
    hosts: {
      bindings: [
        implement(IsolationProbe, {
          keep: ({ fn }) => void blocks.push(fn),
          wait: () => waiting.promise,
        }),
      ],
      onBindings: (value) => void (bindings = value),
    },
  });
  try {
    expect(
      await vm.interpret(
        `IsolationProbe.keep { Fiber.abort("debug block") }
IsolationProbe.keep {
  var f = Fiber.new {
    System.print(IsolationProbe.wait())
    return null
  }
  System.print("try: %(f.try())")
}`,
        { debug: true },
      ),
    ).toBe(0);
    requireFixture(blocks[1], "fixture entry")({});
    await until(
      () => requireFixture<HostBindings>(bindings, "host bindings").parked(),
      "the VM parks in its host call",
    );
    requireFixture(blocks[0], "fixture entry")({});
    const pause = await stopped.promise;
    expect(pause).toMatchObject({ reason: "error", line: 1 });
    expect(vm.output()).toBe("");
    requireFixture(vm.debugger, "caller.test.ts:167: expected vm.debugger").resume("continue");
    waiting.resolve("real answer");
    await until(() => vm.output().includes("try: null\n"), "the program prints try: null");
    expect(vm.output()).toBe("real answer\ntry: null\n");
  } finally {
    vm.debugger?.resume("continue");
    waiting.resolve("real answer");
    await vm.dispose();
  }
}, 10_000);

describe.each(["main", "worker"] as const)("block caller on %s VM", (thread) => {
  test("an early block error is reported without reaching the waiting handler's try", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const waiting = deferred<string>();
    const settled: Array<{
      kind: "fire" | "release";
      id: number;
      failed: number | null;
      idle: boolean;
      early?: boolean;
    }> = [];
    let bindings: HostBindings | null = null;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([IsolationProbe])),
      hosts: {
        bindings: [
          implement(IsolationProbe, {
            keep: ({ fn }) => void blocks.push(fn),
            wait: () => waiting.promise,
          }),
        ],
        onBindings: (value) => void (bindings = value),
        onBlockSettled: (value) => void settled.push(value),
      },
    });
    try {
      expect(
        await vm.interpret(`IsolationProbe.keep { Fiber.abort("block blew") }
IsolationProbe.keep {
  var waiting = Fiber.new {
    System.print("reply: %(IsolationProbe.wait())")
    return null
  }
  System.print("try: %(waiting.try())")
  System.print("outer done")
}`),
      ).toBe(0);
      requireFixture(blocks[1], "fixture entry")({});
      await until(
        () => requireFixture<HostBindings>(bindings, "host bindings").parked(),
        "the VM parks in its host call",
      );
      expect(requireFixture<HostBindings>(bindings, "host bindings").parked()).toBe(true);
      requireFixture(blocks[0], "fixture entry")({});
      await until(() => settled.some((value) => value.early), "the early block settles");
      expect(settled.find((value) => value.early)).toEqual({
        kind: "fire",
        id: 1,
        run: 2,
        failed: 1,
        idle: false,
        early: true,
      });
      expect(vm.errors().some((error) => error.type === 1 && error.message === "block blew")).toBe(
        true,
      );
      expect(vm.errors().some((error) => error.type === 2 && error.line === 1)).toBe(true);
      waiting.resolve("real answer");
      await until(() => vm.output().includes("outer done\n"), "the program prints outer done");
      expect(vm.output()).toBe("reply: real answer\ntry: null\nouter done\n");
    } finally {
      waiting.resolve("real answer");
      await vm.dispose();
    }
  });
  test("a failed middle block does not skip the rest of an early batch", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const waiting = deferred<string>();
    const failed: number[] = [];
    let bindings: HostBindings | null = null;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([IsolationProbe])),
      hosts: {
        bindings: [
          implement(IsolationProbe, {
            keep: ({ fn }) => void blocks.push(fn),
            wait: () => waiting.promise,
          }),
        ],
        onBindings: (value) => void (bindings = value),
        onBlockSettled: ({ failed: id, early }) => {
          if (early && id !== null) failed.push(id);
        },
      },
    });
    try {
      expect(
        await vm.interpret(`IsolationProbe.keep { System.print("one") }
IsolationProbe.keep { Fiber.abort("middle") }
IsolationProbe.keep { System.print("three") }
IsolationProbe.keep { System.print(IsolationProbe.wait()) }`),
      ).toBe(0);
      requireFixture(blocks[3], "fixture entry")({});
      await until(
        () => requireFixture<HostBindings>(bindings, "host bindings").parked(),
        "the VM parks in its host call",
      );
      requireFixture(blocks[0], "fixture entry")({});
      requireFixture(blocks[1], "fixture entry")({});
      requireFixture(blocks[2], "fixture entry")({});
      await until(
        () => vm.output().includes("three\n") && failed.length > 0,
        "the batch runs past its failed middle block",
      );
      expect(vm.output()).toBe("one\nthree\n");
      expect(
        vm
          .errors()
          .filter((error) => error.type === 1)
          .map((error) => error.message),
      ).toEqual(["middle"]);
      expect(failed).toEqual([2]);
      waiting.resolve("answer");
      await until(() => vm.output().includes("answer\n"), "the program prints answer");
      expect(vm.output()).toBe("one\nthree\nanswer\n");
    } finally {
      waiting.resolve("answer");
      await vm.dispose();
    }
  });
  test("a try inside an early block catches its error and a yield leaves later blocks runnable", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const waiting = deferred<string>();
    const failed: number[] = [];
    let bindings: HostBindings | null = null;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([IsolationProbe])),
      hosts: {
        bindings: [
          implement(IsolationProbe, {
            keep: ({ fn }) => void blocks.push(fn),
            wait: () => waiting.promise,
          }),
        ],
        onBindings: (value) => void (bindings = value),
        onBlockSettled: ({ failed: id }) => {
          if (id !== null) failed.push(id);
        },
      },
    });
    try {
      expect(
        await vm.interpret(`IsolationProbe.keep {
  var f = Fiber.new { Fiber.abort("caught") }
  System.print(f.try())
}
IsolationProbe.keep { Fiber.yield() }
IsolationProbe.keep { System.print("after yield") }
IsolationProbe.keep { System.print(IsolationProbe.wait()) }`),
      ).toBe(0);
      requireFixture(blocks[3], "fixture entry")({});
      await until(
        () => requireFixture<HostBindings>(bindings, "host bindings").parked(),
        "the VM parks in its host call",
      );
      requireFixture(blocks[0], "fixture entry")({});
      requireFixture(blocks[1], "fixture entry")({});
      requireFixture(blocks[2], "fixture entry")({});
      // System.print sends text and newline separately; the early block's
      // leave notification follows both. Seeing its text is not completion.
      await until(
        () =>
          vm.output().includes("after yield\n") &&
          !requireFixture<HostBindings>(bindings, "host bindings").runningBlocks().includes(3),
        "the block after the yield runs and leaves",
      );
      expect(vm.output()).toBe("caught\nafter yield\n");
      expect(vm.errors()).toEqual([]);
      expect(failed).toEqual([]);
      expect(
        requireFixture<HostBindings>(
          bindings,
          "caller.test.ts:340: expected bindings",
        ).runningBlocks(),
      ).toEqual([4]);
      waiting.resolve("answer");
      await until(() => vm.output().includes("answer\n"), "the program prints answer");
      expect(vm.output()).toBe("caught\nafter yield\nanswer\n");
    } finally {
      waiting.resolve("answer");
      await vm.dispose();
    }
  });
  test("a failed early block does not strand later idle callbacks", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const waiting = deferred<undefined>();
    let bindings: HostBindings | null = null;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void blocks.push(fn),
            see: () => {},
            wait: () => waiting.promise,
          }),
        ],
        onBindings: (value) => void (bindings = value),
      },
    });
    try {
      expect(
        await vm.interpret(`CallerProbe.keep { Fiber.abort("early failed") }
CallerProbe.keep { System.print("later ran") }
CallerProbe.keep { CallerProbe.wait() }`),
      ).toBe(0);
      requireFixture(blocks[2], "fixture entry")({});
      await until(
        () => requireFixture<HostBindings>(bindings, "host bindings").parked(),
        "the VM parks in its host call",
      );
      expect(requireFixture<HostBindings>(bindings, "host bindings").parked()).toBe(true);
      requireFixture(blocks[0], "fixture entry")({});
      await until(() => vm.errors().length > 0, "the block's error is reported");
      expect(vm.errors().some((error) => error.message.includes("early failed"))).toBe(true);
      requireFixture(blocks[1], "fixture entry")({});
      await until(() => vm.output().includes("later ran"), "the program prints later ran");
      expect(vm.output()).toContain("later ran");
    } finally {
      waiting.resolve(undefined);
      await vm.dispose();
    }
  });
  test("a dead early-answer ticket requeues its due blocks in order", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const waiting = deferred<undefined>();
    let bindings: HostBindings | null = null;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void blocks.push(fn),
            see: () => {},
            wait: () => waiting.promise,
          }),
        ],
        onBindings: (value) => void (bindings = value),
      },
    });
    try {
      expect(
        await vm.interpret(`CallerProbe.keep { Fiber.abort("early failed") }
CallerProbe.keep { System.print("due one") }
CallerProbe.keep { System.print("due two") }
CallerProbe.keep { CallerProbe.wait() }`),
      ).toBe(0);
      requireFixture(blocks[3], "fixture entry")({});
      await until(
        () => requireFixture<HostBindings>(bindings, "host bindings").parked(),
        "the VM parks in its host call",
      );
      expect(requireFixture<HostBindings>(bindings, "host bindings").parked()).toBe(true);
      requireFixture(blocks[0], "fixture entry")({});
      requireFixture(blocks[1], "fixture entry")({});
      requireFixture(blocks[2], "fixture entry")({});
      await until(() => vm.output().includes("due two\n"), "the program prints due two");
      expect(vm.output()).toBe("due one\ndue two\n");
    } finally {
      waiting.resolve(undefined);
      await vm.dispose();
    }
  });
  test("suspending an early block does not strand later callbacks", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const waiting = deferred<undefined>();
    let bindings: HostBindings | null = null;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void blocks.push(fn),
            see: () => {},
            wait: () => waiting.promise,
          }),
        ],
        onBindings: (value) => void (bindings = value),
      },
    });
    try {
      expect(
        await vm.interpret(`CallerProbe.keep { Fiber.suspend() }
CallerProbe.keep { System.print("after suspend") }
CallerProbe.keep { CallerProbe.wait() }`),
      ).toBe(0);
      requireFixture(blocks[2], "fixture entry")({});
      await until(
        () => requireFixture<HostBindings>(bindings, "host bindings").parked(),
        "the VM parks in its host call",
      );
      expect(requireFixture<HostBindings>(bindings, "host bindings").parked()).toBe(true);
      requireFixture(blocks[0], "fixture entry")({});
      await until(
        () => !requireFixture<HostBindings>(bindings, "host bindings").parked(),
        "the parked call is answered",
      );
      requireFixture(blocks[1], "fixture entry")({});
      await until(() => vm.output().includes("after suspend"), "the program prints after suspend");
      expect(vm.output()).toContain("after suspend");
    } finally {
      waiting.resolve(undefined);
      await vm.dispose();
    }
  });
  test("settlement attributes a failed block and reports idle after queued work", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const ids: number[] = [];
    const settled: Array<{
      kind: "fire" | "release";
      id: number;
      failed: number | null;
      idle: boolean;
    }> = [];
    let bindings: HostBindings | null = null;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void blocks.push(fn),
            see: () => {},
            wait: () => {},
          }),
        ],
        blockCaller: (id) => void ids.push(id),
        onBlockSettled: (value) => void settled.push(value),
        onBindings: (value) => void (bindings = value),
      },
    });
    try {
      expect(
        await vm.interpret(`CallerProbe.keep { Fiber.abort("first") }
CallerProbe.keep { System.print("second") }`),
      ).toBe(0);
      expect(requireFixture<HostBindings>(bindings, "host bindings").blocksBusy()).toBe(false);
      requireFixture(blocks[0], "fixture entry")({});
      requireFixture(blocks[1], "fixture entry")({});
      expect(requireFixture<HostBindings>(bindings, "host bindings").blocksBusy()).toBe(true);
      await until(() => settled.length >= 2, "2 blocks settle");
      expect(settled).toEqual([
        {
          kind: "fire",
          id: requireFixture(ids[0], "fixture entry"),
          run: 1,
          failed: ids[0],
          idle: false,
        },
        {
          kind: "fire",
          id: requireFixture(ids[1], "fixture entry"),
          run: 2,
          failed: null,
          idle: true,
        },
      ]);
      expect(requireFixture<HostBindings>(bindings, "host bindings").blocksBusy()).toBe(false);
      requireFixture(blocks[1], "fixture entry").release();
      await until(() => settled.length >= 3, "3 blocks settle");
      expect(settled[2]).toEqual({
        kind: "release",
        id: ids[1],
        run: null,
        failed: null,
        idle: true,
      });
    } finally {
      await vm.dispose();
    }
  });

  test("a block is released when its caller's signal aborts, once", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const settled: Array<{ kind: "fire" | "release"; id: number }> = [];
    const life = new AbortController();
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void blocks.push(fn),
            see: () => {},
            wait: () => {},
          }),
        ],
        blockCaller: () => ({ signal: life.signal }),
        onBlockSettled: ({ kind, id }) => void settled.push({ kind, id }),
      },
    });
    try {
      expect(await vm.interpret('CallerProbe.keep { System.print("ran") }')).toBe(0);
      life.abort();
      await until(() => settled.length > 0, "a block settles");
      expect(settled.map((s) => s.kind)).toEqual(["release"]);
      // Its caller has ended: it is never fired, and a later release is a no-op.
      blocks[0]({});
      blocks[0].release();
      for (let i = 0; i < 5; i++) await tick();
      expect(settled.map((s) => s.kind)).toEqual(["release"]);
      expect(vm.output()).not.toContain("ran");
    } finally {
      await vm.dispose();
    }
  });

  test("a block failing inside a parked block is reported while the outer block carries on", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const ids: number[] = [];
    const settled: Array<{
      kind: "fire" | "release";
      id: number;
      failed: number | null;
      idle: boolean;
      early?: boolean;
    }> = [];
    const waiting = deferred<undefined>();
    let bindings: HostBindings | null = null;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void blocks.push(fn),
            see: () => {},
            wait: () => waiting.promise,
          }),
        ],
        blockCaller: (id) => void ids.push(id),
        onBlockSettled: (value) => void settled.push(value),
        onBindings: (value) => void (bindings = value),
      },
    });
    try {
      expect(
        await vm.interpret(`CallerProbe.keep {
  CallerProbe.wait()
  System.print("outer finished")
}
CallerProbe.keep { Fiber.abort("inner") }`),
      ).toBe(0);
      requireFixture(blocks[0], "fixture entry")({});
      await until(
        () => requireFixture<HostBindings>(bindings, "host bindings").parked(),
        "the VM parks in its host call",
      );
      expect(requireFixture<HostBindings>(bindings, "host bindings").parked()).toBe(true);
      requireFixture(blocks[1], "fixture entry")({});
      await until(() => settled.length > 0, "a block settles");
      expect(settled[0]).toEqual({
        kind: "fire",
        id: ids[1],
        run: 2,
        failed: ids[1],
        idle: false,
        early: true,
      });
      waiting.resolve(undefined);
      await until(
        () => vm.output().includes("outer finished"),
        "the program prints outer finished",
      );
      expect(vm.output()).toContain("outer finished");
      await until(() => settled.length >= 2, "2 blocks settle");
      expect(settled[1]).toEqual({ kind: "fire", id: ids[0], run: 1, failed: null, idle: true });
    } finally {
      waiting.resolve(undefined);
      await vm.dispose();
    }
  });
  test("queued blocks retain their adopted caller, including nested adoption", async () => {
    const signals = [new AbortController(), new AbortController(), new AbortController()];
    const seen: Array<[string, AbortSignal]> = [];
    const kept: WrenCallback<Record<string, never>>[] = [];
    let current = signals[0].signal;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void kept.push(fn),
            see: ({ name }, caller) => void seen.push([name, caller.signal]),
            wait: () => {},
          }),
        ],
        caller: () => ({ signal: current }),
      },
    });
    try {
      expect(
        await vm.interpret(`Host.post("__wren.flush", "\\"begin\\"")
CallerProbe.keep {
  CallerProbe.see("A")
  Host.post("__wren.flush", "\\"end\\"")
  CallerProbe.keep { CallerProbe.see("nested") }
}`),
      ).toBe(0);
      current = signals[1].signal;
      expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("B") }')).toBe(0);
      current = requireFixture(signals[2], "fixture entry").signal;
      requireFixture(kept[0], "fixture entry")({});
      requireFixture(kept[1], "fixture entry")({});
      await until(() => seen.length >= 2, "the host sees 2 calls");
      expect(vm.errors()).toEqual([]);
      expect(seen.map(([name]) => name)).toEqual(["A", "B"]);
      expect(requireFixture(seen[0], "fixture entry")[1]).toBe(
        requireFixture(signals[0], "fixture entry").signal,
      );
      expect(requireFixture(seen[1], "fixture entry")[1]).toBe(
        requireFixture(signals[1], "fixture entry").signal,
      );
      requireFixture(kept[2], "fixture entry")({});
      await until(() => seen.length >= 3, "the host sees 3 calls");
      expect(requireFixture(seen[2], "fixture entry")[0]).toBe("nested");
      expect(requireFixture(seen[2], "fixture entry")[1]).toBe(
        requireFixture(signals[0], "fixture entry").signal,
      );
      expect(await vm.interpret("null")).toBe(0);
    } finally {
      await vm.dispose();
    }
  });

  test("a failed block leaves the next interpret with its own caller", async () => {
    const adopted = new AbortController();
    const direct = new AbortController();
    const seen: AbortSignal[] = [];
    let current = adopted.signal;
    let block: WrenCallback<Record<string, never>> | null = null;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void (block = fn),
            see: (_args, caller) => void seen.push(caller.signal),
            wait: () => {},
          }),
        ],
        caller: () => ({ signal: current }),
      },
    });
    try {
      expect(await vm.interpret('CallerProbe.keep { Fiber.abort("boom") }')).toBe(0);
      requireFixture<WrenCallback<Record<string, never>>>(block, "callback")({});
      await until(() => vm.errors().length > 0, "the block's error is reported");
      expect(vm.errors().some((error) => error.message.includes("boom"))).toBe(true);
      current = direct.signal;
      expect(await vm.interpret('CallerProbe.see("after")')).toBe(0);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe(direct.signal);
    } finally {
      await vm.dispose();
    }
  });

  test("blocks delivered during a parked call restore its outer caller", async () => {
    const signals = [new AbortController(), new AbortController(), new AbortController()];
    const seen: Array<[string, AbortSignal]> = [];
    const kept: WrenCallback<Record<string, never>>[] = [];
    let current = signals[0].signal;
    const answer = deferred<string>();
    let offered = false;
    let bindings: HostBindings | null = null;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void kept.push(fn),
            see: ({ name }, caller) => {
              seen.push([name, caller.signal]);
              if (name === "B") answer.resolve("null");
            },
            wait: () => {},
          }),
        ],
        caller: () => ({ signal: current }),
        onBindings: (made) => void (bindings = made),
      },
      methods: {
        "probe.park": () =>
          requireFixture<HostBindings>(bindings, "caller.test.ts:722: expected bindings").park(
            answer.promise,
            () => {
              if (offered) return;
              offered = true;
              kept[0]({});
              kept[1]({});
            },
          ),
      },
    });
    try {
      expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("A") }')).toBe(0);
      current = signals[1].signal;
      expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("B") }')).toBe(0);
      current = signals[2].signal;
      expect(
        await vm.interpret('Host.callJSON("probe.park", null)\nCallerProbe.see("outer")'),
      ).toBe(0);
      expect(vm.errors()).toEqual([]);
      expect(seen.map(([name]) => name)).toEqual(["A", "B", "outer"]);
      expect(seen[0][1]).toBe(signals[0].signal);
      expect(seen[1][1]).toBe(signals[1].signal);
      expect(seen[2][1]).toBe(signals[2].signal);
    } finally {
      await vm.dispose();
    }
  });

  test("a nested block restores the parked outer block's caller", async () => {
    const outer = new AbortController();
    const inner = new AbortController();
    const changed = new AbortController();
    const answer = deferred<string>();
    const seen: Array<[string, AbortSignal]> = [];
    const kept: WrenCallback<Record<string, never>>[] = [];
    let current = outer.signal;
    let bindings: HostBindings | null = null;
    let offered = false;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void kept.push(fn),
            see: ({ name }, caller) => {
              seen.push([name, caller.signal]);
              if (name === "inner") answer.resolve("null");
            },
            wait: () => {},
          }),
        ],
        caller: () => ({ signal: current }),
        onBindings: (made) => void (bindings = made),
      },
      methods: {
        "probe.park": () =>
          requireFixture<HostBindings>(bindings, "caller.test.ts:778: expected bindings").park(
            answer.promise,
            () => {
              if (offered) return;
              offered = true;
              kept[1]({});
            },
          ),
      },
    });
    try {
      expect(
        await vm.interpret(`CallerProbe.keep {
  Host.callJSON("probe.park", null)
  CallerProbe.see("outer")
}`),
      ).toBe(0);
      current = inner.signal;
      expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("inner") }')).toBe(0);
      current = changed.signal;
      requireFixture(kept[0], "fixture entry")({});
      await until(() => seen.length >= 2, "the host sees 2 calls");
      expect(vm.errors()).toEqual([]);
      expect(seen.map(([name]) => name)).toEqual(["inner", "outer"]);
      expect(seen[0][1]).toBe(inner.signal);
      expect(seen[1][1]).toBe(outer.signal);
      expect(await vm.interpret("null")).toBe(0);
    } finally {
      answer.resolve("null");
      await vm.dispose();
    }
  });

  test("a called block still uses the bindings' adopted caller", async () => {
    const adopted = new AbortController();
    const changed = new AbortController();
    const seen: AbortSignal[] = [];
    let current = adopted.signal;
    let block: WrenCallback<Record<string, never>> | null = null;
    let vm: Awaited<ReturnType<typeof createTestVM>> | null = null;
    vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void (block = fn),
            see: (_args, caller) => void seen.push(caller.signal),
            wait: () => {},
          }),
        ],
        caller: () => ({ signal: current }),
      },
    });
    try {
      expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("override") }')).toBe(0);
      current = changed.signal;
      requireFixture<WrenCallback<Record<string, never>>>(block, "callback")({});
      await until(() => seen.length > 0, "the host sees a call");
      expect(vm.errors()).toEqual([]);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe(adopted.signal);
      expect(await vm.interpret("null")).toBe(0);
    } finally {
      await vm.dispose();
    }
  });

  test("an adopted form reads its window when the block calls the host", async () => {
    const oldWindow = { name: "before show" };
    const shownWindow = { name: "Form2" };
    let window: typeof oldWindow = oldWindow;
    let block: WrenCallback<Record<string, never>> | null = null;
    const seen: unknown[] = [];
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void (block = fn),
            see: (_args, caller) => void seen.push(caller.window),
            wait: () => {},
          }),
        ],
        caller: () => ({
          get window() {
            return window as never;
          },
        }),
      },
    });
    try {
      expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("Form2") }')).toBe(0);
      window = shownWindow;
      requireFixture<WrenCallback<Record<string, never>>>(block, "callback")({});
      await until(() => seen.length > 0, "the host sees a call");
      expect(vm.errors()).toEqual([]);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe(shownWindow);
    } finally {
      await vm.dispose();
    }
  });

  test("a failed block cannot become a parked successor's outer caller", async () => {
    const a = new AbortController();
    const b = new AbortController();
    const gate = deferred<undefined>();
    const entered = deferred<undefined>();
    const kept: WrenCallback<Record<string, never>>[] = [];
    const seen: AbortSignal[] = [];
    let current = a.signal;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void kept.push(fn),
            see: (_args, caller) => void seen.push(caller.signal),
            wait: () => {
              entered.resolve(undefined);
              return gate.promise;
            },
          }),
        ],
        caller: () => ({ signal: current }),
      },
    });
    try {
      expect(await vm.interpret('CallerProbe.keep { Fiber.abort("boom") }')).toBe(0);
      current = b.signal;
      expect(
        await vm.interpret('CallerProbe.keep {\n  CallerProbe.wait()\n  CallerProbe.see("B")\n}'),
      ).toBe(0);
      requireFixture(kept[0], "fixture entry")({});
      await until(() => vm.errors().length > 0, "the block's error is reported");
      expect(vm.errors().some((error) => error.message.includes("boom"))).toBe(true);
      kept[1]({});
      await entered.promise;
      gate.resolve(undefined);
      await until(() => seen.length > 0, "the host sees a call");
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe(b.signal);
    } finally {
      gate.resolve(undefined);
      await vm.dispose();
    }
  });

  test("a second block parked in the next interpret retains its caller", async () => {
    const a = new AbortController();
    const b = new AbortController();
    const gate = deferred<undefined>();
    const entered = deferred<undefined>();
    const kept: WrenCallback<Record<string, never>>[] = [];
    const seen: Array<[string, AbortSignal]> = [];
    let current = a.signal;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => void kept.push(fn),
            see: ({ name }, caller) => void seen.push([name, caller.signal]),
            wait: () => {
              entered.resolve(undefined);
              return gate.promise;
            },
          }),
        ],
        caller: () => ({ signal: current }),
      },
    });
    try {
      expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("A") }')).toBe(0);
      current = b.signal;
      expect(
        await vm.interpret('CallerProbe.keep {\n  CallerProbe.wait()\n  CallerProbe.see("B")\n}'),
      ).toBe(0);
      kept[0]({});
      kept[1]({});
      await entered.promise;
      // The first interpret's result may arrive while B is parked.
      for (let i = 0; i < 5; i++) await tick();
      gate.resolve(undefined);
      await until(() => seen.length >= 2, "the host sees 2 calls");
      expect(vm.errors()).toEqual([]);
      expect(seen.map(([name]) => name)).toEqual(["A", "B"]);
      expect(seen[0][1]).toBe(a.signal);
      expect(seen[1][1]).toBe(b.signal);
    } finally {
      gate.resolve(undefined);
      await vm.dispose();
    }
  });
});

test("a recorded result while a worker block is parked preserves its caller", async () => {
  const adopted = new AbortController();
  const current = new AbortController();
  const wait = deferred<undefined>();
  const started = deferred<undefined>();
  let owner = adopted.signal;
  let block: WrenCallback<Record<string, never>> | null = null;
  const seen: AbortSignal[] = [];
  const vm = await createTestVM({
    thread: "worker",
    stdlib: true,
    library: emitWren(reachable([Probe])),
    hosts: {
      bindings: [
        implement(Probe, {
          keep: ({ fn }) => void (block = fn),
          see: (_args, caller) => void seen.push(caller.signal),
          wait: () => {
            started.resolve(undefined);
            return wait.promise;
          },
        }),
      ],
      caller: () => ({ signal: owner }),
    },
  });
  try {
    expect(
      await vm.interpret(`CallerProbe.keep {
  CallerProbe.wait()
  CallerProbe.see("after")
}`),
    ).toBe(0);
    owner = current.signal;
    requireFixture<WrenCallback<Record<string, never>>>(
      block,
      "caller.test.ts:1014: expected block",
    )({});
    await started.promise;
    const surface = requiredProperty(
      requireFixture(vm.drawing, "caller.test.ts:1015: expected vm.drawing"),
      "record",
      "expected drawing.record",
    ).record();
    await requiredProperty(
      requireFixture(vm.drawing, "caller.test.ts:1016: expected vm.drawing"),
      "recorded",
      "expected drawing.recorded",
    ).recorded(surface, 0);
    wait.resolve(undefined);
    await until(() => seen.length > 0, "the host sees a call");
    expect(vm.errors()).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(adopted.signal);
    expect(await vm.interpret("null")).toBe(0);
  } finally {
    wait.resolve(undefined);
    await vm.dispose();
  }
});

test("a paused block keeps its caller through a stopped-thread interpret", async () => {
  const adopted = new AbortController();
  const changed = new AbortController();
  const paused = deferred<undefined>();
  const finished = deferred<undefined>();
  const seen: AbortSignal[] = [];
  let current = adopted.signal;
  let block: WrenCallback<Record<string, never>> | null = null;
  let vm: Awaited<ReturnType<typeof createTestVM>> | null = null;
  vm = await createTestVM({
    thread: "worker",
    stdlib: true,
    library: emitWren(reachable([Probe])),
    debug: {
      onPause: () => {
        paused.resolve(undefined);
      },
      blocks: { stepInto: () => true },
    },
    hosts: {
      bindings: [
        implement(Probe, {
          keep: ({ fn }) => void (block = fn),
          see: (_args, caller) => void seen.push(caller.signal),
          wait: () => {},
        }),
      ],
      caller: () => ({ signal: current }),
      onBlockSettled: ({ kind }) => {
        if (kind === "fire") finished.resolve(undefined);
      },
    },
  });
  try {
    expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("after") }')).toBe(0);
    current = changed.signal;
    requireFixture<WrenCallback<Record<string, never>>>(
      block,
      "caller.test.ts:1061: expected block",
    )({});
    await paused.promise;
    expect(seen).toEqual([]);
    const debugger_ = vm.debugger as EngineDebugger;
    expect(await debugger_.interpretStopped("null")).toBe(0);
    debugger_.resume("continue");
    await finished.promise;
    expect(vm.errors()).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(adopted.signal);
  } finally {
    await vm.dispose();
  }
});
