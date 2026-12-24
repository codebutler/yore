import { z } from "zod";
import { required as strictFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { bindHost, type HostBindings } from "./dispatch.ts";
import { RESUME } from "./emit-wren.ts";
import { createTestVM, deferred, until } from "../test-vm.ts";
import { defineService, implement, method, type WrenCallback } from "./index.ts";
import { emitWren, reachable } from "./emit-wren.ts";
import { t } from "./types.ts";

/** Resume a parked call; a synchronous answer or throw becomes a promise. */
async function resume(binding: HostBindings, ticket: string): Promise<string> {
  return strictFixture(binding.methods[RESUME], "expected binding.methods[RESUME]")(ticket);
}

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
      const a = resumeSchema.parse(JSON.parse(await first));
      const second = binding.park(inner.promise);
      await binding.fire(2, []);
      const b = resumeSchema.parse(JSON.parse(await second));
      if (outcome === "outer first") outer.resolve('"outer"');
      if (outcome === "reject") inner.reject(new Error("inner failed"));
      else inner.resolve('"inner"');
      const result = await resume(binding, JSON.stringify(b.__wren_resume)).then(
        (value) => value,
        (error: unknown) => error,
      );
      if (outcome === "reject") {
        expect(result).toBeInstanceOf(Error);
        if (!(result instanceof Error)) throw new Error("Expected inner rejection");
        expect(result.message).toBe("inner failed");
      } else expect(result).toBe('"inner"');
      await binding.fire(3, []);
      expect(queued).toEqual([]);
      const next = queuedSchema.parse(
        JSON.parse(
          await strictFixture(
            binding.methods[RESUME],
            "expected binding.methods[RESUME]",
          )(JSON.stringify(a.__wren_resume)),
        ),
      );
      expect(next.run.map((run) => run[0])).toEqual([3]);
      outer.resolve('"outer"');
      expect(
        await strictFixture(
          binding.methods[RESUME],
          "expected binding.methods[RESUME]",
        )(JSON.stringify(a.__wren_resume)),
      ).toBe('"outer"');
      const stale = await resume(binding, JSON.stringify(a.__wren_resume)).catch(
        (error: unknown) => error,
      );
      expect(stale).toBeInstanceOf(Error);
      if (!(stale instanceof Error)) throw new Error("Expected stale ticket rejection");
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
    const a = resumeSchema.parse(JSON.parse(await first));
    await binding.fire(2, []);
    const second = binding.park(inner.promise);
    await binding.fire(3, []);
    const b = resumeSchema.parse(JSON.parse(await second));
    await binding.fire(4, []);
    binding.interpretEnded();
    expect(queued).toHaveLength(2);
    expect(queued[0]).toContain(", 2, ");
    expect(queued[1]).toContain(", 4, ");
    binding.interpretEnded();
    outer.resolve("null");
    inner.resolve("null");
    for (const ticket of [a.__wren_resume, b.__wren_resume]) {
      const stale = await resume(binding, JSON.stringify(ticket)).catch((error: unknown) => error);
      expect(stale).toBeInstanceOf(Error);
      if (!(stale instanceof Error)) throw new Error("Expected stale ticket rejection");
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
    const entered = [deferred<undefined>(), deferred<undefined>()];
    const releases = [deferred<undefined>(), deferred<undefined>()];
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
          if (value.early && value.failed !== null)
            strictFixture(blocks[2], "expected blocks[2]")({});
        },
        bindings: [
          implement(Probe, {
            keep: ({ fn }) => {
              blocks.push(fn);
            },
            wait: () => {
              const i = waits++;
              strictFixture(entered[i], "expected entered[i]").resolve(undefined);
              return strictFixture(releases[i], "expected releases[i]").promise;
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
      await strictFixture(entered[0], "expected entered[0]").promise;
      strictFixture(blocks[0], "expected blocks[0]")({});
      await strictFixture(entered[1], "expected entered[1]").promise;
      strictFixture(blocks[1], "expected blocks[1]")({});
      await until(() => seen.includes("inside"), "inner callback ran");
      strictFixture(releases[1], "expected releases[1]").resolve(undefined);
      await until(() => seen.includes("after"), "callback in enclosing resume gap ran");
      expect(seen).toEqual(["inside", "after"]);
      expect(waits).toBe(2);
      await until(() => binding.parked(), "enclosing host call waits again");
      strictFixture(releases[0], "expected releases[0]").resolve(undefined);
      expect(await active).toBe(0);
      expect(
        vm.errors().filter((error: unknown) => error.message === "nested failed"),
      ).toHaveLength(1);
    } finally {
      for (const release of releases) release.resolve(undefined);
      await vm.dispose();
    }
  });
}

const resumeSchema = z.looseObject({ __wren_resume: z.number() });
const queuedSchema = z.looseObject({ run: z.array(z.array(z.unknown())) });

test("the calls that wait for a busy script are limited, and the next ones are run again after it", async () => {
  const queued: string[] = [];
  const ran: Array<() => void> = [];
  let dropped = 0;
  const binding = bindHost([], {
    interpretLibrary: (source) => {
      queued.push(source);
      return new Promise<number>((resolve) => {
        ran.push(() => {
          resolve(0);
        });
      });
    },
    waitingBlocks: { limit: 3, onDropped: () => dropped++ },
  });
  try {
    for (let i = 0; i < 5; i++) await binding.fire(1, []);
    expect([queued.length, dropped]).toEqual([3, 2]);
    // One the host waits for is not dropped, nor the only one of its block.
    const awaited = binding.fire(1, [], true).catch(() => {});
    await binding.fire(2, []);
    expect([queued.length, dropped]).toEqual([5, 2]);
    await binding.fire(2, []);
    expect([queued.length, dropped]).toEqual([5, 3]);
    for (const done of ran.splice(0)) done();
    await Bun.sleep(0);
    await binding.fire(1, []);
    expect([queued.length, dropped]).toEqual([6, 3]);
    binding.dispose();
    await awaited;
  } finally {
    binding.dispose();
  }
});
