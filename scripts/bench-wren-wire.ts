import { required as requirePresent } from "../sdk/std/testing/required.ts";
// What one generated host call costs a Wren program, split into its parts,
// on both VM threads. Each variant runs N iterations of one statement in a
// Wren loop, timed from the page around `interpret` (so a worker VM's
// transport and the page's applying are inside the number), fastest of RUNS.
//
//   floor       a Wren method call, nothing crosses
//   map         + building the wire map (the generated body's checks + map)
//   encode      + JSON_.stringify of that map
//   localNoop   one `LocalHost_.local` crossing to a no-op page method
//   postNoop    Host.postJSON to a no-op page method (encode + cross + parse)
//   postReal    a generated fluent post (`b.enabled(true)`)
//   rawCall     one RawHost_.call (asyncify suspend) to a no-op page method
//   callNoop    Host.callJSON to a no-op page method (including result parsing)
//   callReal    a generated waited call (`b.isEnabled()`)
//
// Run: bun scripts/bench-wren-wire.ts [N] [RUNS] [main|worker|both]
import { createTestVM } from "../sdk/wren/test-vm.ts";

const N = Number(process.argv[2] ?? 5000);
const RUNS = Number(process.argv[3] ?? 5);
const THREADS =
  (process.argv[4] ?? "both") === "both"
    ? ["main", "worker"]
    : [requirePresent(process.argv[4], "expected process.argv[4]")];

const VARIANTS: Record<string, string> = {
  floor: "Bench_.noop(b, true)",
  map: "Bench_.map(b, true)",
  encode: "Bench_.encode(b, true)",
  localNoop: 'LocalHost_.local("__wren.post", "bench.noop", "{}")',
  localDeep: "Bench_.deep(b)",
  postText: 'Host.post("bench.noop", "{\\"self\\":1,\\"value\\":true}")',

  postNoop: 'Host.postJSON("bench.noop", {"self": b.id_, "value": true})',
  postReal: "b.enabled(true)",
  rawCall: 'RawHost_.call("bench.noop", "{}")',
  callNoop: 'Host.callJSON("bench.noop", {"self": b.id_})',
  callReal: "b.isEnabled()",
};

const PRELUDE = `import "gui/toolkit" for Box
class Bench_ {
  static noop(b, v) { b }
  static map(b, v) {
    if (v != null) Ensure.bool(v, "value")
    var m = {"self": b.id_, "value": v}
    return b
  }
  static deep(b) { deep2(b) }
  static deep2(b) { deep3(b) }
  static deep3(b) { LocalHost_.local("__wren.post", "bench.noop", "{}") }
  static encode(b, v) {
    if (v != null) Ensure.bool(v, "value")
    var m = JSON_.stringify({"self": b.id_, "value": v})
    return b
  }
}
var b = Box.new()
`;

for (const thread of THREADS) {
  const vm = await createTestVM({
    thread: thread as "main" | "worker",
    stdlib: true,
    methods: { "bench.noop": () => "null" },
  });
  const rc0 = await vm.interpret(PRELUDE);
  if (rc0 !== 0) throw new Error(`prelude failed: ${JSON.stringify(vm.errors())}`);
  const best: Record<string, number> = {};
  for (let r = 0; r < RUNS; r++)
    for (const [name, stmt] of Object.entries(VARIANTS)) {
      const t0 = performance.now();
      const rc = await vm.interpret(`for (i in 1..${String(N)}) ${stmt}`);
      const ms = performance.now() - t0;
      if (rc !== 0) throw new Error(`${name} failed: ${JSON.stringify(vm.errors())}`);
      best[name] = Math.min(best[name] ?? Infinity, ms);
    }
  console.log(`\n[${thread} VM] N=${String(N)}, fastest of ${String(RUNS)}: µs per iteration`);
  for (const [name, ms] of Object.entries(best))
    console.log(`  ${name.padEnd(10)} ${((ms * 1000) / N).toFixed(2).padStart(8)}`);
  await vm.dispose();
}
process.exit(0);
