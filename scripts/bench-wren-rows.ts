// A Wrench Repeater's row build on both VM threads (the Todo sample's rows):
// `[wrench-rows]`'s own timing of N rows, fastest of RUNS, with a Wren floor
// of fixed work timed in the same VM so a loaded host scales both alike.
//
// Run: bun scripts/bench-wren-rows.ts [N] [RUNS] [main|worker|both]
import { readFileSync } from "node:fs";
import { parseProject } from "../sdk/wren/runtime/project-model.ts";
import { startProgramHost } from "../sdk/wren/runtime/testing/program-host.ts";

const N = Number(process.argv[2] ?? 200);
const RUNS = Number(process.argv[3] ?? 3);
const which = process.argv[4] ?? "both";
const THREADS = which === "both" ? (["main", "worker"] as const) : [which as "main" | "worker"];
const doc = () =>
  parseProject(
    readFileSync(new URL("../test-fixtures/wrench/todo-form.wrench", import.meta.url), "utf8"),
  );

for (const thread of THREADS) {
  let best = Infinity;
  let floor = Infinity;
  for (let r = 0; r < RUNS; r++) {
    const run = await startProgramHost(doc(), { rowsDebug: true, thread });
    const f0 = performance.now();
    if (!process.env.NOFLOOR)
      await run.vm.interpret(`var floorList = []
for (i in 1..100000) {
  var m = {"x": i, "y": "%(i)"}
  floorList.add(m["y"])
}`);
    floor = Math.min(floor, performance.now() - f0);
    run.vm.reset();
    const C = ((globalThis as any).__wireCount = {
      calls: {},
      posts: {},
      sample: {},
      callBytes: 0,
      postBytes: 0,
    });
    await run.vm.interpret(
      `Forms.TodoForm.todos.set((1..${N}).map {|i| Todo.new("Item %(i)") }.toList)`,
    );
    const m = /built in ([\d.]+) ms/.exec(run.vm.output());
    if (!m)
      throw new Error(
        `no [wrench-rows] line: ${run.vm.output()} ${JSON.stringify(run.vm.errors())}`,
      );
    best = Math.min(best, Number(m[1]));
    (globalThis as any).__wireCount = null;
    if (process.env.COUNT) {
      const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
      console.log(
        `calls ${sum(C.calls)} (${C.callBytes} B), posts ${sum(C.posts)} (${C.postBytes} B)`,
      );
      for (const [k, v] of Object.entries({ ...C.calls })
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12))
        console.log("  call", k, v);
      for (const [k, v] of Object.entries({ ...C.posts })
        .sort((a, b) => b[1] - a[1])
        .slice(0, 30))
        console.log("  post", k, v, JSON.stringify(C.sample[k]));
    }
    run.vm.dispose();
  }
  console.log(`[${thread} VM] ${N} rows: ${best.toFixed(0)} ms (floor ${floor.toFixed(0)} ms)`);
}
process.exit(0);
