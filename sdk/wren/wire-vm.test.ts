// The binding wire without the Wren JSON writer: `RawHost_.json` (C) writes
// what `JSON_.stringify` writes, or answers null so the binding falls back
// to it; a positional post carries what its JSON map carried.

import { describe, expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";
import { defineClass, defineService, event, implement, method } from "./bindings/index.ts";
import { bindHost } from "./bindings/dispatch.ts";
import { emitWren, reachable } from "./bindings/emit-wren.ts";
import { t } from "./bindings/types.ts";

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

// ── Subscriptions are posts ─────────────────────────────────────────────

const WireBell = defineClass("WireBell", {
  description: "Rings its Ring event from a waited call.",
  methods: { ring: method({ n: t.int }, t.void, "Fires Ring with n, synchronously.") },
  events: {
    Ring: event({ n: t.int }, "Rung."),
    Broken: event({}, "An event whose hook cannot be subscribed."),
  },
});
const WireBells = defineService("WireBells", {
  description: "Makes bells.",
  methods: { make: method({}, t.handle(WireBell), "A new bell.") },
});

async function bellVM(thread: "main" | "worker") {
  const bells = implement(WireBells, {
    make: () => {
      let fire: ((args: Record<string, unknown>) => void | Promise<void>) | null = null;
      const bell = implement(WireBell, {
        props: {},
        methods: { ring: ({ n }) => void fire?.({ n }) },
        events: {
          Ring: (f) => void (fire = f),
          Broken: () => {
            throw new Error("this bell has no Broken hook");
          },
        },
      });
      return bell;
    },
  });
  let vm: Awaited<ReturnType<typeof createTestVM>> | null = null;
  const binding = bindHost([bells], {
    interpretLibrary: (src) => vm!.interpret(src, { library: true }),
  });
  vm = await createTestVM({
    thread,
    stdlib: true,
    library: emitWren(reachable([WireBells])),
    methods: binding.methods,
    binMethods: binding.binMethods,
  });
  return { vm, binding };
}

describe("an event subscription is a one-way post", () => {
  for (const thread of ["main", "worker"] as const) {
    test(`a fire right after it in the same turn reaches the block (${thread})`, async () => {
      const { vm, binding } = await bellVM(thread);
      try {
        const rc = await vm.interpret(`var bell = WireBells.make()
bell.onRing {|n| System.print("rang %(n)") }
bell.ring(1)
System.print("after")
`);
        expect(vm.errors()).toEqual([]);
        expect(rc).toBe(0);
        expect(vm.output()).toContain("rang 1\n");
        expect(vm.output()).toContain("after\n");
      } finally {
        vm.dispose();
        binding.dispose();
      }
    });

    test(`a failed subscription is a runtime error at its line; the program goes on (${thread})`, async () => {
      const { vm, binding } = await bellVM(thread);
      try {
        const rc = await vm.interpret(`var bell = WireBells.make()
bell.onBroken { System.print("never") }
System.print("after")
`);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("after\n");
        const errors = vm.errors();
        expect(errors[0]).toMatchObject({
          type: 1,
          message: "wirebell.onBroken: this bell has no Broken hook",
          post: true,
        });
        expect(
          errors.slice(1).some((e) => e.type === 2 && e.module === "main" && e.line === 2),
        ).toBe(true);
      } finally {
        vm.dispose();
        binding.dispose();
      }
    });
  }
});
