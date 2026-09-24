// The Wrench object model's compile gate and boot budget (bindings plan §7,
// §9.8): the stdlib bootstrap plus the whole generated prelude — every
// control class, the Form, the library — compiles in a fresh VM with no
// errors, and a worker VM with it boots within 100 ms (the median of five,
// after one warm-up that pays wasm instantiation). The numbers are logged so
// a creep is visible before it fails.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createVM } from "../wren/index.ts";
import { lineCount } from "../wren/source-lines.ts";
import { CONTROL_TYPES } from "./controls/registry.ts";
import { parseProject } from "./project-model.ts";
import { preludeForms, preludeSource } from "./prelude.ts";

// Wall-clock is only asserted on a developer machine. CI's xs runner (2 vCPUs
// under `bun test --parallel=4`) measured the stdlib boot at 153 ms and then
// 430 ms for a ~35 ms local boot, so no fixed CI budget is honest; the logged
// numbers still show a creep there, and the compile check below still runs.
const BOOT_BUDGET_MS = 100;
const ASSERT_BOOT_TIME = !process.env.CI;

/** The biggest sample's prelude: every control type, its forms, its menus. */
function library(): string {
  const project = parseProject(
    readFileSync(new URL("../apps/wrench/samples/bill-splitter.wrench", import.meta.url), "utf8"),
  );
  return preludeSource(
    preludeForms(project.forms),
    CONTROL_TYPES.map((t) => t.type),
  );
}

test("the prelude compiles with the stdlib, with zero errors", async () => {
  const errors: string[] = [];
  const vm = await createVM({
    stdlib: true,
    library: library(),
    onError: (type, module, line, message) => errors.push(`${type} ${module}:${line} ${message}`),
  });
  expect(await vm.interpret("System.print([Form, Control, Button, Event])")).toBe(0);
  expect(errors).toEqual([]);
  vm.dispose();
});

test(`stdlib + prelude: worker boot within ${BOOT_BUDGET_MS} ms`, async () => {
  const source = library();
  const boot = async (thread: "main" | "worker") => {
    (await createVM({ stdlib: true, thread, library: source })).dispose();
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      const vm = await createVM({ stdlib: true, thread, library: source });
      times.push(performance.now() - t0);
      vm.dispose();
    }
    return times.sort((a, b) => a - b)[2]!;
  };
  const main = await boot("main");
  const worker = await boot("worker");
  console.log(
    `[wrench-prelude] ${lineCount(source)} lines; boot median main ${main.toFixed(1)} ms, worker ${worker.toFixed(1)} ms`,
  );
  if (ASSERT_BOOT_TIME) {
    expect(worker).toBeLessThan(BOOT_BUDGET_MS);
    expect(main).toBeLessThan(BOOT_BUDGET_MS);
  }
});
