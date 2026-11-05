// What the wire costs on its way INTO Wren, on both VM threads: waited calls'
// results by kind, a block fired inside a waited call (an early answer), and
// host-initiated fires (each one an interpret of `Callbacks_.fireQueue_`).
// Timed from the page, fastest of RUNS, µs per operation.
//
//   isEnabled   a waited call answering a Bool
//   tooltip     a waited call answering a String
//   color       a waited call answering a value (a Color)
//   make        a waited call answering a handle (a new widget)
//   ring        a waited call that fires a block with a 6-field sample
//   fire        a host fire with that sample, the VM idle, awaited one by one
//   burst       N host fires in a row, awaited together
//
// Run: bun scripts/bench-wren-events.ts [N] [RUNS] [main|worker|both]
import { createTestVM } from "../sdk/wren/test-vm.ts";
import {
  defineClass,
  defineService,
  defineValue,
  event,
  implement,
  method,
} from "../sdk/wren/bindings/index.ts";
import { bindHost } from "../sdk/wren/bindings/dispatch.ts";
import { emitWren, reachable } from "../sdk/wren/bindings/emit-wren.ts";
import { t } from "../sdk/wren/bindings/types.ts";

const N = Number(process.argv[2] ?? 2000);
const RUNS = Number(process.argv[3] ?? 3);
const which = process.argv[4] ?? "both";
const THREADS = which === "both" ? (["main", "worker"] as const) : [which as "main" | "worker"];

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
  description: "Rings.",
  methods: { ring: method({ n: t.int }, t.void, "Fires Ring with a sample, synchronously.") },
  events: { Ring: event({ e: t.value(Sample) }, "Rung.") },
});
const Bells = defineService("BenchBells", {
  description: "Bells.",
  methods: { make: method({}, t.handle(Bell), "A bell.") },
});
const sample = (n: number) => ({
  e: { x: n, y: 2, button: "left", clickCount: 1, shift: false, ctrl: false },
});

for (const thread of THREADS) {
  let fire: ((args: Record<string, unknown>) => void | Promise<void>) | null = null;
  const bells = implement(Bells, {
    make: () =>
      implement(Bell, {
        props: {},
        methods: { ring: ({ n }) => void fire?.(sample(n)) },
        events: { Ring: (f) => void (fire = f) },
      }),
  });
  let vm: Awaited<ReturnType<typeof createTestVM>> | null = null;
  const binding = bindHost([bells], {
    interpretLibrary: (src) => vm!.interpret(src, { library: true }),
  });
  vm = await createTestVM({
    thread,
    stdlib: true,
    library: emitWren(reachable([Bells])),
    methods: binding.methods,
    binMethods: binding.binMethods,
  });
  // The toolkit calls run in a VM of their own: two bindings' handle ids
  // would share one Refs_ table.
  const tk = await createTestVM({ thread, stdlib: true });
  if (
    (await tk.interpret(
      `import "gui/toolkit" for Box\nimport "std/color" for Color\nvar b = Box.new().tooltip("Hello there").background(Color.hex("#336699"))`,
    )) !== 0
  )
    throw new Error(JSON.stringify(tk.errors()));
  const rc = await vm.interpret(`var bell = BenchBells.make()
var count = 0
bell.onRing {|e| count = count + e.x }`);
  if (rc !== 0) throw new Error(JSON.stringify(vm.errors()));
  const best: Record<string, number> = {};
  const keep = (name: string, ms: number) => (best[name] = Math.min(best[name] ?? Infinity, ms));
  for (let r = 0; r < RUNS; r++) {
    for (const [name, stmt, on] of [
      ["isEnabled", "b.isEnabled()", tk],
      ["tooltip", "b.getTooltip()", tk],
      ["color", "b.getBackground()", tk],
      ["make", "Box.new()", tk],
      ["ring", "bell.ring(i)", vm],
    ] as const) {
      const t0 = performance.now();
      await on.interpret(`for (i in 1..${N}) ${stmt}`);
      keep(name, ((performance.now() - t0) * 1000) / N);
    }
    let t0 = performance.now();
    for (let i = 0; i < N; i++) await fire!(sample(i));
    keep("fire", ((performance.now() - t0) * 1000) / N);
    t0 = performance.now();
    const all: Array<void | Promise<void>> = [];
    for (let i = 0; i < N; i++) all.push(fire!(sample(i)));
    await Promise.all(all);
    await vm.interpret("count = count");
    keep("burst", ((performance.now() - t0) * 1000) / N);
  }
  for (const v of [vm, tk])
    if (v.errors().length) throw new Error(JSON.stringify(v.errors().slice(0, 3)));
  console.log(
    `[${thread} VM] N=${N}, fastest of ${RUNS}, µs: ` +
      Object.entries(best)
        .map(([k, v]) => `${k} ${v.toFixed(1)}`)
        .join(", "),
  );
  vm.dispose();
  tk.dispose();
  binding.dispose();
}
process.exit(0);
