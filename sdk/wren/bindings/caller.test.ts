import { describe, expect, test } from "bun:test";
import { createTestVM, deferred, tick } from "../test-vm.ts";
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

test("watchdog End sweeps an early block's due callbacks", async () => {
  const blocks: WrenCallback<Record<string, never>>[] = [];
  const waiting = deferred<void>();
  const flagged = deferred<void>();
  const output: string[] = [];
  const errors: string[] = [];
  let bindings: HostBindings | null = null;
  const vm = await createVM({
    thread: "worker",
    stdlib: true,
    library: emitWren(reachable([Probe])),
    write: (text) => output.push(text),
    onError: (_type, _module, _line, message) => errors.push(message),
    watchdog: { budgetMs: 50, onNotResponding: () => flagged.resolve() },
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
    const rc = await vm.interpret(`CallerProbe.keep {
  while (true) {}
}
CallerProbe.keep { System.print("due after End") }
CallerProbe.keep { CallerProbe.wait() }`);
    expect(errors).toEqual([]);
    expect(rc).toBe(0);
    blocks[2]!({});
    for (let i = 0; i < 100 && !bindings!.parked(); i++) await tick();
    expect(bindings!.parked()).toBe(true);
    blocks[0]!({});
    blocks[1]!({});
    await flagged.promise;
    vm.watchdog!.end();
    for (let i = 0; i < 100 && !output.join("").includes("due after End"); i++) await tick();
    expect(errors).toContain(WATCHDOG_MESSAGE);
    expect(output.join("")).toContain("due after End");
  } finally {
    waiting.resolve();
    vm.dispose();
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
          refresh: () => paintBlock!({}),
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
    tickBlock!({});
    for (let i = 0; i < 200 && settled.length < 2; i++) await tick();
    expect(settled).toHaveLength(2);
    tickBlock!({});
    for (let i = 0; i < 200 && settled.length < 4; i++) await tick();
    expect(settled).toHaveLength(4);
    expect(vm.output()).toBe("tick\npaint\ntick\npaint\n");
  } finally {
    vm.dispose();
  }
});

describe.each(["main", "worker"] as const)("block caller on %s VM", (thread) => {
  test("a failed early block does not strand later idle callbacks", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const waiting = deferred<void>();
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
      blocks[2]!({});
      for (let i = 0; i < 100 && !bindings!.parked(); i++) await tick();
      expect(bindings!.parked()).toBe(true);
      blocks[0]!({});
      for (let i = 0; i < 100 && !vm.errors().length; i++) await tick();
      expect(vm.errors().some((error) => error.message.includes("early failed"))).toBe(true);
      blocks[1]!({});
      for (let i = 0; i < 100 && !vm.output().includes("later ran"); i++) await tick();
      expect(vm.output()).toContain("later ran");
    } finally {
      waiting.resolve();
      vm.dispose();
    }
  });
  test("a dead early-answer ticket requeues its due blocks in order", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const waiting = deferred<void>();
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
      blocks[3]!({});
      for (let i = 0; i < 100 && !bindings!.parked(); i++) await tick();
      expect(bindings!.parked()).toBe(true);
      blocks[0]!({});
      blocks[1]!({});
      blocks[2]!({});
      for (let i = 0; i < 100 && !vm.output().includes("due two"); i++) await tick();
      expect(vm.output()).toBe("due one\ndue two\n");
    } finally {
      waiting.resolve();
      vm.dispose();
    }
  });
  test("suspending an early block does not strand later callbacks", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const waiting = deferred<void>();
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
      blocks[2]!({});
      for (let i = 0; i < 100 && !bindings!.parked(); i++) await tick();
      expect(bindings!.parked()).toBe(true);
      blocks[0]!({});
      for (let i = 0; i < 100 && bindings!.parked(); i++) await tick();
      blocks[1]!({});
      for (let i = 0; i < 100 && !vm.output().includes("after suspend"); i++) await tick();
      expect(vm.output()).toContain("after suspend");
    } finally {
      waiting.resolve();
      vm.dispose();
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
      expect(bindings!.blocksBusy()).toBe(false);
      blocks[0]!({});
      blocks[1]!({});
      expect(bindings!.blocksBusy()).toBe(true);
      for (let i = 0; i < 100 && settled.length < 2; i++) await tick();
      expect(settled).toEqual([
        { kind: "fire", id: ids[0]!, failed: ids[0], idle: false },
        { kind: "fire", id: ids[1]!, failed: null, idle: true },
      ]);
      expect(bindings!.blocksBusy()).toBe(false);
      blocks[1]!.release();
      for (let i = 0; i < 100 && settled.length < 3; i++) await tick();
      expect(settled[2]).toEqual({ kind: "release", id: ids[1], failed: null, idle: true });
    } finally {
      vm.dispose();
    }
  });

  test("a block failing inside a parked block is the reported failure", async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const ids: number[] = [];
    const settled: Array<{
      kind: "fire" | "release";
      id: number;
      failed: number | null;
      idle: boolean;
    }> = [];
    const waiting = deferred<void>();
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
        await vm.interpret(`CallerProbe.keep { CallerProbe.wait() }
CallerProbe.keep { Fiber.abort("inner") }`),
      ).toBe(0);
      blocks[0]!({});
      for (let i = 0; i < 100 && !bindings!.parked(); i++) await tick();
      expect(bindings!.parked()).toBe(true);
      blocks[1]!({});
      for (let i = 0; i < 100 && !settled.length; i++) await tick();
      expect(settled[0]).toEqual({ kind: "fire", id: ids[0], failed: ids[1], idle: true });
    } finally {
      waiting.resolve();
      vm.dispose();
    }
  });
  test("queued blocks retain their adopted caller, including nested adoption", async () => {
    const signals = [new AbortController(), new AbortController(), new AbortController()];
    const seen: Array<[string, AbortSignal]> = [];
    const kept: WrenCallback<Record<string, never>>[] = [];
    let current = signals[0]!.signal;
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
      current = signals[1]!.signal;
      expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("B") }')).toBe(0);
      current = signals[2]!.signal;
      kept[0]!({});
      kept[1]!({});
      for (let i = 0; i < 100 && seen.length < 2; i++) await tick();
      expect(vm.errors()).toEqual([]);
      expect(seen.map(([name]) => name)).toEqual(["A", "B"]);
      expect(seen[0]![1]).toBe(signals[0]!.signal);
      expect(seen[1]![1]).toBe(signals[1]!.signal);
      kept[2]!({});
      for (let i = 0; i < 100 && seen.length < 3; i++) await tick();
      expect(seen[2]![0]).toBe("nested");
      expect(seen[2]![1]).toBe(signals[0]!.signal);
      expect(await vm.interpret("null")).toBe(0);
    } finally {
      vm.dispose();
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
      block!({});
      for (let i = 0; i < 100 && !vm.errors().length; i++) await tick();
      expect(vm.errors().some((error) => error.message.includes("boom"))).toBe(true);
      current = direct.signal;
      expect(await vm.interpret('CallerProbe.see("after")')).toBe(0);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe(direct.signal);
    } finally {
      vm.dispose();
    }
  });

  test("blocks delivered during a parked call restore its outer caller", async () => {
    const signals = [new AbortController(), new AbortController(), new AbortController()];
    const seen: Array<[string, AbortSignal]> = [];
    const kept: WrenCallback<Record<string, never>>[] = [];
    let current = signals[0]!.signal;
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
          bindings!.park(answer.promise, () => {
            if (offered) return;
            offered = true;
            kept[0]!({});
            kept[1]!({});
          }),
      },
    });
    try {
      expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("A") }')).toBe(0);
      current = signals[1]!.signal;
      expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("B") }')).toBe(0);
      current = signals[2]!.signal;
      expect(
        await vm.interpret('Host.callJSON("probe.park", null)\nCallerProbe.see("outer")'),
      ).toBe(0);
      expect(vm.errors()).toEqual([]);
      expect(seen.map(([name]) => name)).toEqual(["A", "B", "outer"]);
      expect(seen[0]![1]).toBe(signals[0]!.signal);
      expect(seen[1]![1]).toBe(signals[1]!.signal);
      expect(seen[2]![1]).toBe(signals[2]!.signal);
    } finally {
      vm.dispose();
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
          bindings!.park(answer.promise, () => {
            if (offered) return;
            offered = true;
            kept[1]!({});
          }),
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
      kept[0]!({});
      for (let i = 0; i < 100 && seen.length < 2; i++) await tick();
      expect(vm.errors()).toEqual([]);
      expect(seen.map(([name]) => name)).toEqual(["inner", "outer"]);
      expect(seen[0]![1]).toBe(inner.signal);
      expect(seen[1]![1]).toBe(outer.signal);
      expect(await vm.interpret("null")).toBe(0);
    } finally {
      answer.resolve("null");
      vm.dispose();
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
      block!({});
      for (let i = 0; i < 100 && !seen.length; i++) await tick();
      expect(vm.errors()).toEqual([]);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe(adopted.signal);
      expect(await vm.interpret("null")).toBe(0);
    } finally {
      vm.dispose();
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
      block!({});
      for (let i = 0; i < 100 && !seen.length; i++) await tick();
      expect(vm.errors()).toEqual([]);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe(shownWindow);
    } finally {
      vm.dispose();
    }
  });

  test("a failed block cannot become a parked successor's outer caller", async () => {
    const a = new AbortController();
    const b = new AbortController();
    const gate = deferred<void>();
    const entered = deferred<void>();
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
              entered.resolve();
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
      kept[0]!({});
      for (let i = 0; i < 100 && !vm.errors().length; i++) await tick();
      expect(vm.errors().some((error) => error.message.includes("boom"))).toBe(true);
      kept[1]!({});
      await entered.promise;
      gate.resolve();
      for (let i = 0; i < 100 && !seen.length; i++) await tick();
      expect(seen).toHaveLength(1);
      expect(seen[0]).toBe(b.signal);
    } finally {
      gate.resolve();
      vm.dispose();
    }
  });

  test("a second block parked in the next interpret retains its caller", async () => {
    const a = new AbortController();
    const b = new AbortController();
    const gate = deferred<void>();
    const entered = deferred<void>();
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
              entered.resolve();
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
      kept[0]!({});
      kept[1]!({});
      await entered.promise;
      // The first interpret's result may arrive while B is parked.
      for (let i = 0; i < 5; i++) await tick();
      gate.resolve();
      for (let i = 0; i < 100 && seen.length < 2; i++) await tick();
      expect(vm.errors()).toEqual([]);
      expect(seen.map(([name]) => name)).toEqual(["A", "B"]);
      expect(seen[0]![1]).toBe(a.signal);
      expect(seen[1]![1]).toBe(b.signal);
    } finally {
      gate.resolve();
      vm.dispose();
    }
  });
});

test("a recorded result while a worker block is parked preserves its caller", async () => {
  const adopted = new AbortController();
  const current = new AbortController();
  const wait = deferred<void>();
  const started = deferred<void>();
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
            started.resolve();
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
    block!({});
    await started.promise;
    const surface = vm.drawing!.record();
    await vm.drawing!.recorded(surface, 0);
    wait.resolve();
    for (let i = 0; i < 100 && !seen.length; i++) await tick();
    expect(vm.errors()).toEqual([]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(adopted.signal);
    expect(await vm.interpret("null")).toBe(0);
  } finally {
    wait.resolve();
    vm.dispose();
  }
});

test("a paused block keeps its caller through a stopped-thread interpret", async () => {
  const adopted = new AbortController();
  const changed = new AbortController();
  const paused = deferred<void>();
  const finished = deferred<void>();
  const seen: AbortSignal[] = [];
  let current = adopted.signal;
  let block: WrenCallback<Record<string, never>> | null = null;
  let vm: Awaited<ReturnType<typeof createTestVM>> | null = null;
  vm = await createTestVM({
    thread: "worker",
    stdlib: true,
    library: emitWren(reachable([Probe])),
    debug: { onPause: () => paused.resolve(), blocks: { stepInto: () => true } },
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
        if (kind === "fire") finished.resolve();
      },
    },
  });
  try {
    expect(await vm.interpret('CallerProbe.keep { CallerProbe.see("after") }')).toBe(0);
    current = changed.signal;
    block!({});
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
    vm.dispose();
  }
});
