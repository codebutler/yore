import { required as requirePresent } from "../sdk/std/testing/required.ts";
// Browser: await (await import('/scripts/bench-wren-events.ts')).runWrenEvents()
// Bun: bun --preload ./scripts/test-preload.js scripts/bench-wren-events-cli.ts [N] [samples] [main|worker|both] [JSON_.parse|Host.parse]
// Synthetic binding costs, not toolkit allocation/layout costs. Setup and resets
// are untimed. Every sample checks actual Wren results; host events are timed
// through a Wren acknowledgement AND a final interpret barrier. A fire Promise
// alone is deliberately never used as evidence of callback completion.
import { createTestVM, type TestVM } from "../sdk/wren/test-vm.ts";
import {
  defineClass,
  defineService,
  defineValue,
  event,
  implement,
  method,
  t,
} from "../sdk/wren/bindings/index.ts";
import { bindHost } from "../sdk/wren/bindings/dispatch.ts";
import { emitWren, reachable } from "../sdk/wren/bindings/emit-wren.ts";
import { summarize, positiveInteger } from "./benchmark-stats.ts";

type Thread = "main" | "worker";
const Sample = defineValue("BenchSample", {
  description: "A click sample.",
  fields: {
    x: t.num,
    y: t.num,
    button: t.enum(["left", "right"]),
    clickCount: t.int,
    shift: t.bool,
    ctrl: t.bool,
  },
});
const Bell = defineClass("BenchBell", {
  description: "A benchmark handle.",
  methods: {
    ring: method({ n: t.int }, t.void, "Fires an ordinary deferred event inside a waited call."),
    early: method({ n: t.int }, t.void, "Waits for an awaited event inside the host call."),
  },
  events: {
    Ring: event({ e: t.value(Sample) }, "An ordinary deferred event."),
    Early: event({ e: t.value(Sample) }, "An awaited early-answer event.", { awaited: true }),
  },
});
const Bench = defineService("BenchCalls", {
  description: "Synthetic waited calls.",
  methods: {
    primitive: method({}, t.bool, "Answers true."),
    string: method({}, t.string, "Answers a string."),
    value: method({}, t.value(Sample), "Answers a value."),
    handle: method({}, t.handle(Bell), "Answers the existing handle."),
    ack: method({ count: t.int, sum: t.num }, t.void, "Acknowledges event execution."),
  },
});
const sample = (n: number, acknowledge = false) => ({
  e: { x: n, y: 2, button: "left", clickCount: 1, shift: acknowledge, ctrl: false },
});
const cases = [
  "primitive",
  "string",
  "value",
  "handle",
  "ringDeferred",
  "earlyAwaited",
  "fireAckDrain",
  "burstAckDrain",
] as const;
type Case = (typeof cases)[number] | "parseRecord" | "parseList";
type Parser = "JSON_.parse" | "Host.parse";
const parserRecord = JSON.stringify({
  e: { x: 7, y: 2, button: "left", clickCount: 1, shift: false, ctrl: false },
});
const parserList = JSON.stringify(
  Array.from({ length: 50 }, (_, i) => `Item number ${String(i)} — 世界`),
);

async function fixture(thread: Thread, parser?: Parser) {
  let vm: TestVM | undefined;
  let fire: ((args: Record<string, unknown>) => void | Promise<void>) | undefined;
  let early: typeof fire;
  let earlyCompleted = 0;
  const bindingErrors: string[] = [];
  let acknowledge: ((count: number, sum: number) => void) | undefined;
  const bell = implement(Bell, {
    props: {},
    methods: {
      early: async ({ n }) => {
        await requirePresent(early, "expected early")(sample(n));
        earlyCompleted++;
      },
      ring: ({ n }) => {
        void requirePresent(fire, "expected fire")(sample(n));
      },
    },
    events: {
      Early: (f) => {
        early = f;
      },
      Ring: (f) => {
        fire = f;
      },
    },
  });
  const calls = implement(Bench, {
    primitive: () => true,
    string: () => "Hello there — 世界",
    value: () => sample(7).e,
    handle: () => bell,
    ack: ({ count, sum }) => {
      acknowledge?.(count, sum);
    },
  });
  const binding = bindHost([calls], {
    interpretLibrary: (src) => requirePresent(vm, "expected vm").interpret(src, { library: true }),
    onWarn: (error) => {
      bindingErrors.push(String(error));
    },
    onBlockSettled: (settled) => {
      if (settled.failed !== null)
        bindingErrors.push(`Event block ${String(settled.failed)} failed`);
    },
  });
  const run = async (source: string) => {
    const rc = await requirePresent(vm, "expected vm").interpret(source);
    if (rc !== 0 || requirePresent(vm, "expected vm").errors().length || bindingErrors.length)
      throw new Error(
        `${thread}: ${JSON.stringify([...requirePresent(vm, "expected vm").errors(), ...bindingErrors])}`,
      );
  };
  const dispose = async () => {
    await vm?.dispose();
    binding.dispose();
  };
  try {
    vm = await createTestVM({
      thread,
      stdlib: true,
      library: emitWren(reachable([Bench])),
      methods: binding.methods,
      binMethods: binding.binMethods,
    });
    await run(`var bell = BenchCalls.handle()
var count = 0
var sum = 0
var result = null
bell.onRing {|e|
  count = count + 1
  sum = sum + e.x
  if (e.y != 2 || e.button != "left" || e.clickCount != 1 || e.ctrl) Fiber.abort("Bad event payload")
  if (e.shift) BenchCalls.ack(count, sum)
}
bell.onEarly {|e|
  count = count + 1
  sum = sum + e.x
  if (e.y != 2 || e.button != "left" || e.clickCount != 1 || e.ctrl || e.shift) Fiber.abort("Bad early event payload")
}`);
    if (!fire || !early) throw new Error("Benchmark event subscriptions missing");
    const ack = (expectedCount: number, expectedSum: number) => {
      let timer: ReturnType<typeof setTimeout>;
      const promise = new Promise<void>((resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${thread}: event acknowledgement timed out`));
        }, 30_000);
        acknowledge = (count, sum) => {
          clearTimeout(timer);
          if (count !== expectedCount || sum !== expectedSum)
            reject(
              new Error(
                `Event mismatch: ${String(count)}/${String(sum)}, wanted ${String(expectedCount)}/${String(expectedSum)}`,
              ),
            );
          else resolve();
        };
      });
      return {
        promise,
        clear: () => {
          clearTimeout(timer);
          acknowledge = undefined;
        },
      };
    };
    return {
      thread,
      dispose,
      async measure(name: Case, n: number) {
        await run("count = 0\nsum = 0\nresult = null");
        const settledBefore = earlyCompleted;
        const total = (n * (n + 1)) / 2;
        const checkEvents = `if (count != ${String(n)} || sum != ${String(total)}) Fiber.abort("Event count/checksum mismatch")`;
        const start = performance.now();
        if (name === "fireAckDrain") {
          for (let i = 1; i <= n; i++) {
            const pending = ack(i, (i * (i + 1)) / 2);
            try {
              await Promise.all([
                requirePresent(fire, "expected fire")(sample(i, true)),
                pending.promise,
              ]);
              // The acknowledgement occurs inside the callback; the barrier
              // additionally waits for that callback's return and cleanup.
              await run("result = count");
            } finally {
              pending.clear();
            }
          }
        } else if (name === "burstAckDrain") {
          const pending = ack(n, total);
          try {
            const queued = [];
            for (let i = 1; i <= n; i++)
              queued.push(requirePresent(fire, "expected fire")(sample(i, i === n)));
            await Promise.all([...queued, pending.promise]);
            await run("result = count");
          } finally {
            pending.clear();
          }
        } else {
          const stmt =
            name === "ringDeferred"
              ? "bell.ring(i)"
              : name === "earlyAwaited"
                ? "bell.early(i)"
                : name === "parseRecord" || name === "parseList"
                  ? `result = ${String(parser)}(${JSON.stringify(name === "parseRecord" ? parserRecord : parserList)})`
                  : `result = BenchCalls.${name}()`;
          await run(`for (i in 1..${String(n)}) { ${stmt} }`);
          // Ordinary events are deferred; awaited events finish inside the call.
          if (name === "ringDeferred") await run("result = count");
        }
        const us = ((performance.now() - start) * 1000) / n;
        if (name === "earlyAwaited" && earlyCompleted - settledBefore !== n)
          throw new Error(
            `Expected ${String(n)} awaited host completions, got ${String(earlyCompleted - settledBefore)}`,
          );
        if (
          name === "ringDeferred" ||
          name === "earlyAwaited" ||
          name === "fireAckDrain" ||
          name === "burstAckDrain"
        )
          await run(checkEvents);
        else {
          const valid = {
            primitive: "result == true",
            string: 'result == "Hello there — 世界"',
            value:
              'result.x == 7 && result.y == 2 && result.button == "left" && result.clickCount == 1 && !result.shift && !result.ctrl',
            handle: "result == bell",
            parseRecord:
              'result["e"]["x"] == 7 && result["e"]["y"] == 2 && result["e"]["button"] == "left" && result["e"]["clickCount"] == 1 && result["e"]["shift"] == false && result["e"]["ctrl"] == false',
            parseList:
              'result.count == 50 && result[0] == "Item number 0 — 世界" && result[49] == "Item number 49 — 世界"',
          }[name];
          await run(`if (!(${valid})) Fiber.abort("Wrong waited result")`);
        }
        return us;
      },
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

export async function runWrenEvents(
  options: {
    n?: number;
    samples?: number;
    warmups?: number;
    warmupN?: number;
    threads?: readonly Thread[];
    parser?: Parser;
  } = {},
) {
  const n = positiveInteger(options.n ?? 1000, "n");
  const samples = positiveInteger(options.samples ?? 7, "samples");
  const warmups = positiveInteger(options.warmups ?? 2, "warmups");
  const warmupN = positiveInteger(options.warmupN ?? Math.min(n, 200), "warmupN");
  const threads = options.threads ?? ["main", "worker"];
  if (!threads.length || threads.some((t: string) => t !== "main" && t !== "worker"))
    throw new Error("Invalid threads");
  if (options.parser && !validParser(options.parser)) throw new Error("Invalid parser");
  const selectedCases: readonly Case[] = options.parser
    ? [...cases, "parseRecord", "parseList"]
    : cases;
  const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
  const values = new Map<string, number[]>();
  try {
    for (const thread of threads) fixtures.push(await fixture(thread, options.parser));
    for (let r = -warmups; r < samples; r++) {
      const order = r % 2 ? [...fixtures].reverse() : fixtures;
      for (const f of order) {
        for (let c = 0; c < selectedCases.length; c++) {
          const name = requirePresent(
            selectedCases[(c + r + warmups) % selectedCases.length],
            "expected selectedCases[(c + r + warmups) % selectedCases.length]",
          );
          const us = await f.measure(name, r < 0 ? warmupN : n);
          if (r >= 0) {
            const key = `${f.thread}/${name}`;
            const row = values.get(key) ?? [];
            row.push(us);
            values.set(key, row);
          }
        }
      }
    }
    return {
      environment: typeof navigator === "undefined" ? "Bun (not browser)" : navigator.userAgent,
      n,
      samples,
      warmups,
      warmupN,
      parser: options.parser ?? null,
      units: "microseconds per operation",
      notes:
        "Synthetic waited calls; existing handle, no toolkit/layout. Host fire latency includes one ack host call and interpret drain per event; burst includes one final ack/drain. ringDeferred is an ordinary nonawaited event inside a waited call, including final drain; earlyAwaited returns an awaited event fire Promise from the host and verifies every awaited host completion. Post-sample result checks excluded; event payload checks included. Parsing cases, when selected, measure in-VM parsing plus loop/interpret overhead. Samples interleave threads and rotate case order; do not run concurrent workloads.",
      rows: [...values].map(([name, raw]) => ({ name, ...summarize(raw) })),
    };
  } finally {
    for (const f of fixtures) await f.dispose();
  }
}

function validParser(parser: string): boolean {
  return parser === "JSON_.parse" || parser === "Host.parse";
}
