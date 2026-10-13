import { expect, test } from "bun:test";
import { createVM } from "./index.ts";

test.each(["main", "worker"] as const)(
  "%s VM exposes current globals without executing their methods",
  async (thread) => {
    const vm = await createVM({ thread });
    try {
      expect(vm.inspectGlobals).toBeDefined();
      expect(await vm.interpret('var counter = 1\nvar label = "hello"')).toBe(0);
      expect(await vm.inspectGlobals!()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "counter", type: "Num", value: "1" }),
          expect.objectContaining({ name: "label", type: "String", value: '"hello"' }),
        ]),
      );
      expect(await vm.interpret("counter = counter + 1")).toBe(0);
      expect(
        (await vm.inspectGlobals!()).find((variable) => variable.name === "counter")?.value,
      ).toBe("2");
    } finally {
      await vm.dispose();
    }
  },
);
