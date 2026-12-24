// A program's units are compiled into one module, each with its own imports,
// so a name is imported again and again. The VM once freed a repeated import's
// module name in the middle of its list when a collection fell there, and the
// next name read as a clash ("Module variable is already defined"): Mail's
// fourth form stopped the whole app, by nothing more than its size.
import { expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";

test("an import repeats however the garbage collector falls", async () => {
  const names = Array.from({ length: 40 }, (_, i) => `Name${String(i)}`);
  const vm = await createTestVM({
    modules: { "a/module": names.map((name) => `class ${name} {}`).join("\n") },
  });
  try {
    const line = `import "a/module" for ${names.join(", ")}`;
    const source = Array.from({ length: 4_000 }, () => line).join("\n");
    const code = await vm.interpret(source);
    expect(vm.errors()).toEqual([]);
    expect(code).toBe(0);
  } finally {
    await vm.dispose();
  }
});
