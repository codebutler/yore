import { required as requireFixture } from "../std/testing/required.ts";
// Each awaited run of a block settles with its OWN result (EventDesc.awaited,
// dispatch.ts): every fire is a run with a token, and the block runner posts
// that token back as the run starts, ends, fails or is dropped. Two edges a
// per-block FIFO got wrong: a block released while one of its awaited runs
// was in progress (the next run's DROPPED took the in-progress run's
// result), and a block that ran as one run while a later awaited run of it
// waited (that run's end, or End stopping it, settled the later run).

import { describe, expect, test } from "bun:test";
import { createTestVM, until } from "./test-vm.ts";
import { createVM } from "./index.ts";
import type { HostBindings } from "./bindings/dispatch.ts";

const THREADS = ["main", "worker"] as const;

/** How a run settled, or "pending" while it has not. */
function outcome(run: Promise<void>): () => string {
  let state = "pending";
  run.then(
    () => void (state = "ran"),
    (error: unknown) => {
      if (!(error instanceof Error)) throw error;
      state = error.message;
    },
  );
  return () => state;
}

/** Wait until `count` runs were fired and every one of them has settled. */
function settle(states: (() => string)[], count: number, ms?: number): Promise<void> {
  return until(
    () => states.length >= count && states.every((s) => s() !== "pending"),
    `${String(count)} awaited runs settle`,
    ms,
  );
}

describe("awaited runs settle per run", () => {
  for (const thread of THREADS)
    test(`a block released during its awaited run: that run ends, the next is dropped (${thread})`, async () => {
      let bindings: HostBindings | null = null;
      const currentBindings = (): HostBindings | null => bindings;
      const runs: (() => string)[] = [];
      let id = 0;
      const vm = await createTestVM({
        thread,
        stdlib: true,
        hosts: {
          bindings: [],
          onBindings: (b) => void (bindings = b),
          // The second run comes due while the first sleeps (parked): fired
          // as the sleep starts waiting, not by a timer racing the sleep.
          onWait: (wire) => {
            if (wire === "std/time.Time.sleep" && runs.length === 1)
              runs.push(outcome(requireFixture(bindings, "expected bindings").fire(id, [], true)));
          },
        },
        methods: {
          "probe.arm": (arg) => {
            id = JSON.parse(arg) as number;
            runs.push(outcome(requireFixture(currentBindings(), "bindings").fire(id, [], true)));
            return "null";
          },
        },
      });
      try {
        const rc = await vm.interpret(`import "std/time" for Time
var id = null
var runs = 0
id = Callbacks_.add(Fn.new {
  runs = runs + 1
  System.print("run %(runs)")
  Callbacks_.release(id)
  Time.sleep(60)
  System.print("end %(runs)")
}, null)
Host.callJSON("probe.arm", id)
`);
        expect(rc).toBe(0);
        await settle(runs, 2);
        expect(vm.errors()).toEqual([]);
        expect(vm.output()).toBe("run 1\nend 1\n");
        expect(runs.map((s) => s())).toEqual(["ran", "the block did not run"]);
      } finally {
        await vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`a block's ordinary run ending does not settle its queued awaited run (${thread})`, async () => {
      let bindings: HostBindings | null = null;
      const currentBindings = (): HostBindings | null => bindings;
      const runs: (() => string)[] = [];
      let block = 0;
      const vm = await createTestVM({
        thread,
        stdlib: true,
        hosts: { bindings: [], onBindings: (b) => void (bindings = b) },
        methods: {
          "probe.arm": (arg) => {
            block = JSON.parse(arg) as number;
            void requireFixture(
              currentBindings(),
              "awaited-runs-vm.test.ts:88: expected bindings",
            ).fire(block, [], false);
            return "null";
          },
          // Not a parked binding call: the awaited run fired meanwhile is
          // queued behind the running one, not run inside it.
          "probe.wait": () =>
            new Promise<string>((resolve) => {
              setTimeout(
                () =>
                  runs.push(
                    outcome(
                      requireFixture(
                        bindings,
                        "awaited-runs-vm.test.ts:95: expected bindings",
                      ).fire(block, [], true),
                    ),
                  ),
                5,
              );
              setTimeout(() => {
                resolve("null");
              }, 40);
            }),
        },
      });
      try {
        const rc = await vm.interpret(`var runs = 0
var id = Callbacks_.add(Fn.new {
  runs = runs + 1
  System.print("run %(runs)")
  if (runs == 1) Host.callJSON("probe.wait", null)
  if (runs == 2) Fiber.abort("second run fails")
}, null)
Host.callJSON("probe.arm", id)
`);
        expect(rc).toBe(0);
        await settle(runs, 1);
        expect(vm.output()).toBe("run 1\nrun 2\n");
        expect(runs.map((s) => s())).toEqual(["the block failed"]);
      } finally {
        await vm.dispose();
      }
    });

  // Only a worker VM can be ended (End, the watchdog). End stops the block's
  // ordinary run past its error handling: the interpret ends with that run
  // still on the stack. The awaited run fired while it spun is not that run.
  test("End stopping a block's ordinary run leaves its queued awaited run to run and end", async () => {
    let out = "";
    let bindings: HostBindings | null = null;
    const currentBindings = (): HostBindings | null => bindings;
    let block = 0;
    const vm = await createVM({
      thread: "worker",
      stdlib: true,
      write: (text) => void (out += text),
      hosts: { bindings: [], onBindings: (b) => void (bindings = b) },
      methods: {
        "probe.id": (arg) => {
          block = JSON.parse(arg) as number;
          return "null";
        },
      },
      watchdog: {
        budgetMs: 50,
        onNotResponding: (control) => {
          control.end();
        },
      },
    });
    try {
      const rc = await vm.interpret(`var runs = 0
var id = Callbacks_.add(Fn.new {
  runs = runs + 1
  System.print("run %(runs)")
  if (runs == 1) while (true) {}
}, null)
Host.callJSON("probe.id", id)
`);
      expect(rc).toBe(0);
      void requireFixture(currentBindings(), "awaited-runs-vm.test.ts:150: expected bindings").fire(
        block,
        [],
        false,
      );
      // Fired while the first run spins: queued behind it.
      await until(() => out.includes("run 1\n"), "the first run starts spinning");
      const runs = [outcome(requireFixture(currentBindings(), "bindings").fire(block, [], true))];
      await settle(runs, 1, 10_000);
      expect(out).toBe("run 1\nrun 2\n");
      expect(runs.map((s) => s())).toEqual(["ran"]);
    } finally {
      await vm.dispose();
    }
  }, 20000);
});
