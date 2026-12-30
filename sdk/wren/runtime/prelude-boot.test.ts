// The Wrench object model's compile gate and boot budget (bindings plan §7,
// §9.8): the stdlib bootstrap plus the whole generated prelude — every
// control class, the Form, the library — compiles in a fresh VM with no
// errors, and a worker VM with it boots within 100 ms (the median of five,
// after one warm-up that pays wasm instantiation). The numbers are logged so
// a creep is visible before it fails.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createVM } from "../index.ts";
import { lineCount } from "../source-lines.ts";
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
    readFileSync(
      new URL("../../../test-fixtures/wrench/legacy-samples/bill-splitter.wrench", import.meta.url),
      "utf8",
    ),
  );
  return preludeSource(preludeForms(project.forms));
}

// Compiling the stdlib and this 83 KB prelude is what the test is for: 0.15 s
// on a 2-CPU replica, 2.7 s with eight busy loops beside it (CI shares its
// CPUs with the e2e emulators, and hit bun's 5 s default, #1098).
test("the prelude compiles with the stdlib, with zero errors", async () => {
  const errors: string[] = [];
  const vm = await createVM({
    stdlib: true,
    library: library(),
    onError: (type, module, line, message) =>
      errors.push(`${String(type)} ${module}:${String(line)} ${message}`),
  });
  expect(await vm.interpret("System.print(WrenchHost_)")).toBe(0);
  expect(errors).toEqual([]);
  await vm.dispose();
}, 15_000);

test("a program that cannot start says why", async () => {
  const starting = createVM({ stdlib: true, library: "var Broken = Nowhere.new()\n" });
  const said = await starting.then(
    () => "",
    (error: unknown) => (error as Error).message,
  );
  expect(said).toStartWith("wren: bootstrap failed (");
  expect(said).toContain("Nowhere");
}, 15_000);

// Twelve boots (a warm-up and five samples per thread, six in workers) went
// past bun's 5 s default on a contended CI runner (5.1 s, #1098). Where
// nothing is asserted there is nothing for a median or a warm-up to protect:
// CI boots one worker VM, cold (the main thread's boot is the test above),
// and logs it. With eight busy loops beside a 2-CPU replica that one boot
// took 2.9 s.
const SAMPLES = ASSERT_BOOT_TIME ? 5 : 1;
test(`stdlib + prelude: worker boot within ${String(BOOT_BUDGET_MS)} ms`, async () => {
  const source = library();
  // Each sample starts once the last one's worker has exited (bindings.test.ts).
  const boot = async (thread: "main" | "worker") => {
    if (ASSERT_BOOT_TIME)
      await (await createVM({ stdlib: true, thread, library: source })).dispose();
    const times: number[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const t0 = performance.now();
      const vm = await createVM({ stdlib: true, thread, library: source });
      times.push(performance.now() - t0);
      await vm.dispose();
    }
    return times.sort((a, b) => a - b)[Math.floor(SAMPLES / 2)];
  };
  const worker = await boot("worker");
  if (!ASSERT_BOOT_TIME) {
    console.log(
      `[wrench-prelude] ${String(lineCount(source))} lines; one cold worker boot ${worker.toFixed(1)} ms`,
    );
    return;
  }
  const main = await boot("main");
  console.log(
    `[wrench-prelude] ${String(lineCount(source))} lines; boot median main ${main.toFixed(1)} ms, worker ${worker.toFixed(1)} ms`,
  );
  expect(worker).toBeLessThan(BOOT_BUDGET_MS);
  expect(main).toBeLessThan(BOOT_BUDGET_MS);
}, 15_000);
