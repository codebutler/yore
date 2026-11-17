// Repro for #2039: one generated binding with two large string lists.
// Run before/after a bridge change with `bun scripts/bench-wren-bulk-lists.ts`.
import { createTestVM } from "../sdk/wren/test-vm.ts";
import { bindHost } from "../sdk/wren/bindings/dispatch.ts";
import { defineService, implement, method } from "../sdk/wren/bindings/define.ts";
import { emitWren, reachable } from "../sdk/wren/bindings/emit-wren.ts";
import { t } from "../sdk/wren/bindings/types.ts";
import { bindWasmHost } from "../sdk/platform/wasm.ts";
import { engineWasmHost } from "../sdk/platform/engine-wasm.ts";

// A CLI realm is a Bun host: compile wasm with Bun's own WebAssembly.
bindWasmHost(engineWasmHost);
import { bindGeneratedBindingsSource } from "../sdk/wren/generated-bindings-source.ts";
import { fullGeneratedBindings } from "../sdk/wren/full-generated-bindings.ts";
bindGeneratedBindingsSource(fullGeneratedBindings);

const BulkProbe = defineService("BulkProbe", {
  description: "Measures the generated string-list binding.",
  methods: {
    send: method(
      { values: t.list(t.string), versions: t.optional(t.list(t.string)) },
      t.void,
      "Receives string lists.",
    ),
    noop: method({}, t.void, "Measures an empty host call."),
  },
});

let received = 0;
const binding = bindHost([
  implement(BulkProbe, {
    send: ({ values, versions }) => {
      if (values.length !== 10_000 || versions?.length !== 10_000)
        throw new Error("wrong bulk list length");
      if (values[9_999] !== "task-9999" || versions[9_999] !== "v-9999")
        throw new Error("wrong bulk list contents");
      received++;
    },
    noop: () => {},
  }),
]);
const vm = await createTestVM({
  stdlib: true,
  library: emitWren(reachable([BulkProbe])),
  methods: binding.methods,
  binMethods: binding.binMethods,
});
try {
  const prep = await vm.interpret(`
var xs = []
var vs = []
for (i in 0...10000) {
  xs.add("task-%(i)")
  vs.add("v-%(i)")
}
`);
  if (prep !== 0) throw new Error(JSON.stringify(vm.errors()));
  const run = async (source: string) => {
    vm.reset();
    const start = performance.now();
    const code = await vm.interpret(source);
    if (code !== 0) throw new Error(JSON.stringify(vm.errors()));
    return Math.round((performance.now() - start) * 10) / 10;
  };
  await run("BulkProbe.send(xs, vs)");
  const control = await run("BulkProbe.noop()");
  const bulk = [await run("BulkProbe.send(xs, vs)"), await run("BulkProbe.send(xs, vs)")];
  console.log(JSON.stringify({ rows: 10_000, controlMs: control, bulkMs: bulk, received }));
} finally {
  await vm.dispose();
  binding.dispose();
}
