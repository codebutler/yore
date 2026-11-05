import { expect, test } from "bun:test";
import { bindHost, type HostBindings } from "./dispatch.ts";
import { RESUME } from "./emit-wren.ts";
import { createTestVM, deferred, until } from "../test-vm.ts";
import { defineService, implement, method, type WrenCallback } from "./index.ts";
import { emitWren, reachable } from "./emit-wren.ts";
import { t } from "./types.ts";

for (const outcome of ["resolve", "reject", "outer first"] as const) {
  test(`an enclosing resume gap survives nested ${outcome}`, async () => {
    const queued: string[] = [];
    const binding = bindHost([], {
      interpretLibrary: (source) => {
        queued.push(source);
      },
    });
    const outer = deferred<string>();
    const inner = Promise.withResolvers<string>();
    try {
      const first = binding.park(outer.promise);
      await binding.fire(1, []);
      const a = JSON.parse(await first);
      const second = binding.park(inner.promise);
      await binding.fire(2, []);
      const b = JSON.parse(await second);
      if (outcome === "outer first") outer.resolve('"outer"');
      if (outcome === "reject") inner.reject(new Error("inner failed"));
      else inner.resolve('"inner"');
      const result = await binding.methods[RESUME]!(JSON.stringify(b.__wren_resume)).then(
        (value) => value,
        (error) => error,
      );
      if (outcome === "reject") expect(result.message).toBe("inner failed");
      else expect(result).toBe('"inner"');
      await binding.fire(3, []);
      expect(queued).toEqual([]);
      const next = JSON.parse(await binding.methods[RESUME]!(JSON.stringify(a.__wren_resume)));
      expect(next.run.map((run: unknown[]) => run[0])).toEqual([3]);
      outer.resolve('"outer"');
      expect(await binding.methods[RESUME]!(JSON.stringify(a.__wren_resume))).toBe('"outer"');
      const stale = await binding.methods[RESUME]!(JSON.stringify(a.__wren_resume)).catch(
        (error) => error,
      );
      expect(stale.message).toBe("wren bindings: nothing is waiting on that call.");
    } finally {
      outer.resolve("null");
      inner.resolve("null");
      binding.dispose();
    }
  });
}

test("ending nested resume gaps requeues every undelivered callback once in fire order", async () => {
  const queued: string[] = [];
  const binding = bindHost([], {
    interpretLibrary: (source) => {
      queued.push(source);
    },
  });
  const outer = deferred<string>();
  const inner = Promise.withResolvers<string>();
  try {
    const first = binding.park(outer.promise);
    await binding.fire(1, []);
    const a = JSON.parse(await first);
    await binding.fire(2, []);
    const second = binding.park(inner.promise);
    await binding.fire(3, []);
    const b = JSON.parse(await second);
    await binding.fire(4, []);
    binding.interpretEnded();
    expect(queued).toHaveLength(2);
    expect(queued[0]).toContain(", 2, ");
    expect(queued[1]).toContain(", 4, ");
    binding.interpretEnded();
    outer.resolve("null");
    inner.resolve("null");
    for (const ticket of [a.__wren_resume, b.__wren_resume]) {
      const stale = await binding.methods[RESUME]!(JSON.stringify(ticket)).catch((error) => error);
      expect(stale.message).toBe("wren bindings: nothing is waiting on that call.");
    }
    expect(queued).toHaveLength(2);
    await binding.fire(5, []);
    expect(queued).toHaveLength(3);
  } finally {
    outer.resolve("null");
    inner.resolve("null");
    binding.dispose();
  }
});

const Probe = defineService("ParkedProbe", {
  description: "Exercises callbacks inside nested host waits.",
  methods: {
    keep: method({ fn: t.fn({}) }, t.void, "Keep a callback."),
    wait: method({}, t.void, "Wait for the host."),
    see: method({ name: t.string }, t.void, "Record a callback."),
  },
});

for (const thread of ["main", "worker"] as const) {
  test(`${thread}: a callback fired after nested failure runs before the enclosing wait ends`, async () => {
    const blocks: WrenCallback<Record<string, never>>[] = [];
    const entered = [deferred<void>(), deferred<void>()];
    const releases = [deferred<void>(), deferred<void>()];
    const seen: string[] = [];
    let waits = 0;
    let binding!: HostBindings;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Probe])),
      hosts: {
        onBindings: (value) => {
          binding = value;
        },
        onBlockSettled: (value) => {
          if (value.early && value.failed !== null) blocks[2]!({});
        },
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => {
              blocks.push(fn);
            },
            wait: () => {
              const i = waits++;
              entered[i]!.resolve();
              return releases[i]!.promise;
            },
            see: ({ name }) => {
              seen.push(name);
            },
          }),
        ],
      },
    });
    try {
      expect(
        await vm.interpret(`ParkedProbe.keep {
  ParkedProbe.wait()
  Fiber.abort("nested failed")
}
ParkedProbe.keep { ParkedProbe.see("inside") }
ParkedProbe.keep { ParkedProbe.see("after") }`),
      ).toBe(0);
      const active = vm.interpret("ParkedProbe.wait()");
      await entered[0]!.promise;
      blocks[0]!({});
      await entered[1]!.promise;
      blocks[1]!({});
      await until(() => seen.includes("inside"), "inner callback ran");
      releases[1]!.resolve();
      await until(() => seen.includes("after"), "callback in enclosing resume gap ran");
      expect(seen).toEqual(["inside", "after"]);
      expect(waits).toBe(2);
      await until(() => binding.parked(), "enclosing host call waits again");
      releases[0]!.resolve();
      expect(await active).toBe(0);
      expect(vm.errors().filter((error) => error.message === "nested failed")).toHaveLength(1);
    } finally {
      for (const release of releases) release.resolve();
      vm.dispose();
    }
  });
}
