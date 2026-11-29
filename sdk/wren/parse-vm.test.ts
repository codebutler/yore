import { describe, expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";

for (const thread of ["main", "worker"] as const) {
  describe(`C JSON parser (${thread})`, () => {
    test("preserves numeric range errors from the Wren parser", async () => {
      const vm = await createTestVM({ stdlib: true, thread });
      try {
        const rc = await vm.interpret(`
for (text in ["1e999", "-1e999", "1e-999", "-1e-999", "5e-324"]) {
  System.print(Object.same(RawHost_.parse(text), RawHost_))
  var actual = Fiber.new { Host.parse(text) }
  var original = Fiber.new { JSON_.parse(text) }
  actual.try()
  original.try()
  System.print(actual.error == "Number literal is too large.")
  System.print(actual.error == original.error)
}
// A prior strtod range error must not poison the next valid number.
System.print(Host.parse("1.5"))
System.print(1 / Host.parse("-0"))
`);
        expect(rc).toBe(0);
        expect(vm.errors()).toEqual([]);
        expect(vm.output()).toBe("true\n".repeat(15) + "1.5\n-infinity\n");
      } finally {
        await vm.dispose();
      }
    });

    test("roots a temporary input while parsing triggers garbage collection", async () => {
      const count = 150_000;
      const vm = await createTestVM({
        stdlib: true,
        thread,
        methods: {
          payload: () =>
            JSON.stringify(Array.from({ length: count }, (_, i) => String(i).padStart(32, "x"))),
        },
      });
      try {
        // No Wren local retains the input. The parser reuses the argument
        // slot while constructing enough strings to trigger collection.
        const rc = await vm.interpret(`
var parsed = RawHost_.parse(Host.call("payload", ""))
System.print(parsed.count)
System.print(parsed[0])
System.print(parsed[${String(count - 1)}])
`);
        expect(rc).toBe(0);
        expect(vm.errors()).toEqual([]);
        expect(vm.output()).toBe(
          `${String(count)}\n${"0".padStart(32, "x")}\n${String(count - 1).padStart(32, "x")}\n`,
        );
      } finally {
        await vm.dispose();
      }
    });
  });
}
