// The binding wire without the Wren JSON writer: `RawHost_.json` (C) writes
// what `JSON_.stringify` writes, or answers null so the binding falls back
// to it; a positional post carries what its JSON map carried.

import { describe, expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";

const SPARE = Array.from({ length: 15 }, () => "null").join(", ");

describe("RawHost_.json", () => {
  test("writes what JSON_ writes", async () => {
    const vm = await createTestVM({ stdlib: true });
    try {
      const values = [
        "null",
        "true",
        "false",
        "0",
        "-3",
        "240",
        "0.1",
        "1e20",
        "-2.5e-7",
        "123456789012345",
        "0/0",
        "1/0",
        '"plain"',
        '"quote \\" backslash \\\\ nl \\n tab \\t cr \\r"',
        '"bell \\a esc \\e"',
        '"héllo → ✓"',
        "[1, [2, [3, []]], {}]",
        '{"self": "h7", "value": {"mode": "fixed", "size": 240}}',
        '{"placement": {"x": 0, "y": 0, "horizontal": "start"}, "self": "h8"}',
      ];
      const rc = await vm.interpret(
        values
          .map(
            (v) =>
              `System.print(RawHost_.json(${v}, ${SPARE}) == JSON_.stringify(${v}) ? "same" : RawHost_.json(${v}, ${SPARE}) + " != " + JSON_.stringify(${v}))`,
          )
          .join("\n"),
      );
      expect(vm.errors()).toEqual([]);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("same\n".repeat(values.length));
    } finally {
      vm.dispose();
    }
  });

  test("answers null for what it cannot write, and Host.stringify falls back", async () => {
    const vm = await createTestVM({ stdlib: true });
    try {
      const rc = await vm.interpret(`
class Thing {
  construct new() {}
}
System.print(RawHost_.json(Thing.new(), ${SPARE}))
System.print(RawHost_.json({1: "a"}, ${SPARE}))
System.print(RawHost_.json([Fn.new {}], ${SPARE}))
// Deeper than its spare slots: JSON_ writes it.
var deep = []
for (i in 1..20) deep = [deep]
System.print(RawHost_.json(deep, ${SPARE}))
System.print(Host.stringify(deep) == JSON_.stringify(deep))
`);
      expect(vm.errors()).toEqual([]);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("null\nnull\nnull\nnull\ntrue\n");
    } finally {
      vm.dispose();
    }
  });
});

describe("a positional post", () => {
  for (const thread of ["main", "worker"] as const)
    test(`carries what the JSON map carried (${thread})`, async () => {
      const seen: unknown[] = [];
      const vm = await createTestVM({
        thread,
        stdlib: true,
        // An embedder's plain JSON method for a generated member gets the
        // map its JSON twin would have carried.
        methods: {
          "gui/toolkit.Widget.widthSizing": (json: string) => {
            seen.push(JSON.parse(json));
            return "null";
          },
        },
      });
      try {
        const rc = await vm.interpret(`import "gui/toolkit" for Box
var b = Box.new()
b.widthSizing({"mode": "fixed", "size": 240})
b.tooltip("say \\"hé\\" → ✓")
b.enabled(false)
System.print(b.getTooltip())
System.print(b.isEnabled())
`);
        expect(vm.errors()).toEqual([]);
        expect(rc).toBe(0);
        expect(vm.output()).toBe('say "hé" → ✓\nfalse\n');
        expect(seen).toEqual([{ self: expect.any(String), value: { mode: "fixed", size: 240 } }]);
      } finally {
        vm.dispose();
      }
    });
});
