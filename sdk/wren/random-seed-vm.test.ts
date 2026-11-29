// createVM({ randomSeed }) drives the fork's wrenSetRandomSeed: an unseeded
// `Random.new()` follows the seed instead of the clock. These tests run the
// vendored wasm, so they fail if vendor/wren was built from a fork commit
// without it, or if wren_host.c stops exporting the seam.

import { afterEach, describe, expect, test } from "bun:test";
import { createTestVM, type TestVM } from "./test-vm.ts";

const DRAWS = `import "random" for Random
var a = Random.new()
var b = Random.new()
System.print("%(a.int(1000000)) %(b.int(1000000)) %(Random.new(5).int(1000000))")
`;

const vms: TestVM[] = [];
afterEach(async () => {
  for (const vm of vms.splice(0)) await vm.dispose();
});

describe.each(["main", "worker"] as const)("%s backend", (thread) => {
  async function draws(randomSeed?: number): Promise<string[]> {
    const vm = await createTestVM({ thread, ...(randomSeed !== undefined ? { randomSeed } : {}) });
    vms.push(vm);
    expect(await vm.interpret(DRAWS)).toBe(0);
    expect(vm.errors()).toEqual([]);
    return vm.output().trim().split(" ");
  }

  test("a seeded VM draws the same numbers every run", async () => {
    const first = await draws(1);
    expect(await draws(1)).toEqual(first);
    // Two unseeded Randoms in one program still differ.
    expect(first[0]).not.toBe(first[1]);
  });

  test("another seed draws other numbers; an explicit seed is unaffected", async () => {
    const one = await draws(1);
    const two = await draws(2);
    expect(two[0]).not.toBe(one[0]);
    expect(two[1]).not.toBe(one[1]);
    expect(two[2]).toBe(one[2]);
    // The first unseeded Random is the stream Random.new(seed) gets.
    expect((await draws(5))[0]).toBe(one[2]);
    // A VM never seeded follows the clock: its unseeded Randoms are not
    // seed 1's (time(NULL) is never 1), while its Random.new(5) is the same.
    const clock = await draws();
    expect(clock[0]).not.toBe(one[0]);
    expect(clock[2]).toBe(one[2]);
  });

  test("setRandomSeed reseeds a live VM and counts afresh", async () => {
    const vm = await createTestVM({ thread, randomSeed: 1 });
    vms.push(vm);
    const draw = async () => {
      vm.reset();
      expect(await vm.interpret("System.print(Random.new().int(1000000))")).toBe(0);
      return vm.output();
    };
    expect(await vm.interpret('import "random" for Random')).toBe(0);
    const first = await draw();
    // Without a reseed the count runs on: another stream.
    expect(await draw()).not.toBe(first);
    await vm.setRandomSeed(1);
    expect(await draw()).toBe(first);
  });

  test("the streams are pinned: apps/wrench/help.md quotes these rolls", async () => {
    for (const [randomSeed, rolls] of [
      [1, "[1, 2, 6]"],
      [42, "[4, 1, 5]"],
    ] as const) {
      const vm = await createTestVM({ thread, randomSeed });
      vms.push(vm);
      const source = `import "random" for Random
var r = Random.new()
System.print([r.int(1, 7), r.int(1, 7), r.int(1, 7)])`;
      expect(await vm.interpret(source)).toBe(0);
      expect(vm.output()).toBe(`${rolls}\n`);
    }
  });

  test("a seed outside 0..4294967295 is refused, at creation and later", async () => {
    for (const seed of [-1, 1.5, 2 ** 32, Number.NaN]) {
      expect(createTestVM({ thread, randomSeed: seed })).rejects.toThrow(
        `a random seed must be a whole number from 0 to 4294967295, not ${String(seed)}`,
      );
      await Promise.resolve();
    }
    const vm = await createTestVM({ thread });
    vms.push(vm);
    {
      expect(vm.setRandomSeed(-1)).rejects.toThrow("not -1");
      await Promise.resolve();
    }
  });
});
