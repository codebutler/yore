import { required as strictFixture } from "../std/testing/required.ts";
// The binding wire without the Wren JSON writer: `RawHost_.json` (C) writes
// what `JSON_.stringify` writes, or answers null so the binding falls back
// to it; a positional post carries what its JSON map carried.

import { describe, expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";
import { defineClass, defineService, event, implement, method, prop } from "./bindings/index.ts";
import { bindHost } from "./bindings/dispatch.ts";
import { emitWren, reachable } from "./bindings/emit-wren.ts";
import { t } from "./bindings/types.ts";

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
              `System.print(RawHost_.json(${v}) == JSON_.stringify(${v}) ? "same" : RawHost_.json(${v}) + " != " + JSON_.stringify(${v}))`,
          )
          .join("\n"),
      );
      expect(vm.errors()).toEqual([]);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("same\n".repeat(values.length));
    } finally {
      await vm.dispose();
    }
  });

  test("answers null for what it cannot write, and Host.stringify falls back", async () => {
    const vm = await createTestVM({ stdlib: true });
    try {
      const rc = await vm.interpret(`
class Thing {
  construct new() {}
}
System.print(RawHost_.json(Thing.new()))
System.print(RawHost_.json({1: "a"}))
System.print(RawHost_.json([Fn.new {}]))
// Deeper than it goes: JSON_ writes it.
var deep = []
for (i in 1..70) deep = [deep]
System.print(RawHost_.json(deep))
System.print(Host.stringify(deep) == JSON_.stringify(deep))
`);
      expect(vm.errors()).toEqual([]);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("null\nnull\nnull\nnull\ntrue\n");
    } finally {
      await vm.dispose();
    }
  });
});

describe("RawHost_.parse", () => {
  test("reads what JSON_ reads", async () => {
    const vm = await createTestVM({ stdlib: true });
    try {
      const texts = [
        "null",
        "true",
        "false",
        "0",
        "-0",
        "240",
        "-2.5e-7",
        "1E20",
        "123456789012345",
        '"plain"',
        '"quote \\" backslash \\\\ slash \\/ \\b\\f\\n\\r\\t"',
        '"\\u00e9 \\u2192 \\ud83d\\ude00 lone \\ud800 end"',
        '"héllo → ✓"',
        "[]",
        "{}",
        ' [1, [2, [3, []]], {"a": {"b": null}}] ',
        '{"__wren_resume": 3, "run": [[1, "[{\\"x\\":1}]", 7]]}',
        '{"__ref": ["Box", "h12"]}',
      ];
      const rc = await vm.interpret(
        texts
          .map(
            (text) =>
              `System.print(JSON_.stringify(RawHost_.parse(${JSON.stringify(text)})) == JSON_.stringify(JSON_.parse(${JSON.stringify(text)})) ? "same" : ${JSON.stringify(text)})`,
          )
          .join("\n"),
      );
      expect(vm.errors()).toEqual([]);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("same\n".repeat(texts.length));
    } finally {
      await vm.dispose();
    }
  });

  test("answers RawHost_ for what it refuses; Host.parse gives JSON_'s error", async () => {
    const vm = await createTestVM({ stdlib: true });
    try {
      const bad = ['"', "[1,]", "{1: 2}", "tru", "01", "1.", "[1] x", '"\\x"', ""];
      const rc = await vm.interpret(
        bad
          .map(
            (text) =>
              `System.print(Object.same(RawHost_.parse(${JSON.stringify(text)}), RawHost_))`,
          )
          .join("\n") +
          '\nvar f = Fiber.new { Host.parse("[1,]") }\nf.try()\nvar g = Fiber.new { JSON_.parse("[1,]") }\ng.try()\nSystem.print(f.error != null && f.error == g.error)',
      );
      expect(rc).toBe(0);
      expect(vm.output()).toBe("true\n".repeat(bad.length + 1));
    } finally {
      await vm.dispose();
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
        expect(seen).toHaveLength(1);
        expect(seen[0]).toMatchObject({ value: { mode: "fixed", size: 240 } });
        expect(seen[0]?.self).toEqual(expect.any(String));
      } finally {
        await vm.dispose();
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
  const ring = Promise.withResolvers<undefined>();
  const binding = bindHost([bells], {
    onBlockSettled: () => {
      ring.resolve(undefined);
    },
    interpretLibrary: (src) => strictFixture(vm, "expected vm").interpret(src, { library: true }),
  });
  vm = await createTestVM({
    thread,
    stdlib: true,
    library: emitWren(reachable([WireBells])),
    methods: binding.methods,
    binMethods: binding.binMethods,
  });
  return { vm, binding, ringDelivered: ring.promise };
}

describe("an event subscription is a one-way post", () => {
  for (const thread of ["main", "worker"] as const) {
    test(`a fire right after it in the same turn reaches the block (${thread})`, async () => {
      const { vm, binding, ringDelivered } = await bellVM(thread);
      try {
        const rc = await vm.interpret(`var bell = WireBells.make()
bell.onRing {|n| System.print("rang %(n)") }
bell.ring(1)
System.print("after")
`);
        expect(rc).toBe(0);
        await ringDelivered;
        expect(vm.errors()).toEqual([]);
        expect(vm.output()).toContain("rang 1\n");
        expect(vm.output()).toContain("after\n");
      } finally {
        await vm.dispose();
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
        await vm.dispose();
        binding.dispose();
      }
    });
  }
});

// ── What the review of the positional wire pinned ────────────────────────

const WireBox = defineClass("WireBox", {
  description: "Records what posts bring it.",
  props: {
    label: prop(t.text, "Any value's text."),
    name: prop(t.string, "A string."),
    n: prop(t.num, "A number."),
  },
  methods: {
    put: method({ v: t.any }, t.void, "Keeps any value.", { fluent: true, nowait: true }),
    ring: method({}, t.void, "Waits, fires Outer while the call is parked, then answers."),
    pending: method({}, t.int, "Counts how many Ring blocks are owned by a live caller."),
  },
  events: {
    Outer: event({}, "Fired by ring()."),
    Ring: event({ n: t.int }, "Fired by the test."),
  },
});
const WireBoxes = defineService("WireBoxes", {
  description: "Makes boxes.",
  methods: { make: method({}, t.handle(WireBox), "A new box.") },
});

async function boxVM(thread: "main" | "worker") {
  const seen: Record<string, unknown[]> = { label: [], name: [], n: [], put: [] };
  type Fire = (args: Record<string, unknown>) => void | Promise<void>;
  let outer: Fire | null = null;
  const rings: Fire[] = [];
  // The Outer block's own owner: a form the test can unload.
  const outerOwner = new AbortController();
  const boxes = implement(WireBoxes, {
    make: () =>
      implement(WireBox, {
        props: {
          label: {
            get: () => "",
            set: (v) => void strictFixture(seen.label, "expected seen.label").push(v),
          },
          name: {
            get: () => "",
            set: (v) => void strictFixture(seen.name, "expected seen.name").push(v),
          },
          n: { get: () => 0, set: (v) => void strictFixture(seen.n, "expected seen.n").push(v) },
        },
        methods: {
          put: ({ v }) => void strictFixture(seen.put, "expected seen.put").push(v),
          ring: async () => {
            await new Promise((r) => setTimeout(r, 0));
            void outer?.({});
            await new Promise((r) => setTimeout(r, 20));
          },
          pending: () => 0,
        },
        events: { Outer: (f) => void (outer = f), Ring: (f) => void rings.push(f) },
      }),
  });
  let vm: Awaited<ReturnType<typeof createTestVM>> | null = null;
  const owners: Array<{ event: string; owned: boolean }> = [];
  const binding = bindHost([boxes], {
    interpretLibrary: (src) => strictFixture(vm, "expected vm").interpret(src, { library: true }),
    blockCaller: (_id, subscribed) =>
      subscribed?.event === "Outer" ? { signal: outerOwner.signal } : undefined,
    caller: () => ({}),
  });
  vm = await createTestVM({
    thread,
    stdlib: true,
    library: emitWren(reachable([WireBoxes])),
    methods: binding.methods,
    binMethods: binding.binMethods,
  });
  return {
    vm,
    binding,
    seen,
    outerOwner,
    owners,
    ring: (n: number) => strictFixture(rings[0], "expected rings[0]")({ n }),
  };
}

describe("a positional post's arguments", () => {
  for (const thread of ["main", "worker"] as const) {
    test(`an argument no writer can send aborts at the caller's line (${thread})`, async () => {
      const { vm, binding, seen } = await boxVM(thread);
      try {
        const rc = await vm.interpret(`class U {
  construct new() {}
}
var box = WireBoxes.make()
var f = Fiber.new { box.label = U.new() }
f.try()
System.print(f.error)
var g = Fiber.new { box.put(Fn.new {}) }
g.try()
System.print(g.error)
`);
        expect(rc).toBe(0);
        expect(vm.output()).toBe(
          "A U can't be sent to the host.\nA Fn can't be sent to the host.\n",
        );
        expect(seen.label).toEqual([]);
        expect(seen.put).toEqual([]);
      } finally {
        await vm.dispose();
        binding.dispose();
      }
    });

    test(`nested values that cannot be written fail as they did (${thread})`, async () => {
      const { vm, binding, seen } = await boxVM(thread);
      try {
        const rc = await vm.interpret(`class U {
  construct new() {}
}
var box = WireBoxes.make()
box.put([U.new()])
var f = Fiber.new { box.put({"a": U.new()}) }
f.try()
System.print(f.error)
System.print(box.pending())
`);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("Right operand must be a string.\n0\n");
        expect(seen.put).toEqual([[null]]);
      } finally {
        await vm.dispose();
        binding.dispose();
      }
    });

    test(`a string with a NUL, and -0, arrive whole (${thread})`, async () => {
      const { vm, binding, seen } = await boxVM(thread);
      try {
        const rc = await vm.interpret(`var box = WireBoxes.make()
box.name = "a\\0b"
box.label = "c\\0d"
box.n = -0
System.print(box.pending())
`);
        expect(vm.errors()).toEqual([]);
        expect(rc).toBe(0);
        expect(seen.name).toEqual(["a\u0000b"]);
        expect(seen.label).toEqual(["c\u0000d"]);
        expect(Object.is(strictFixture(seen.n, "expected seen.n")[0], -0)).toBe(true);
      } finally {
        await vm.dispose();
        binding.dispose();
      }
    });

    test(`a subscription made by a block running inside a reactive flush is that block's owner's (${thread})`, async () => {
      const { vm, binding, outerOwner, ring } = await boxVM(thread);
      try {
        // The effect runs inside a flush; its waited call is answered early
        // with the Outer block (owned by outerOwner), which subscribes Ring
        // while the flush still holds the page's posts.
        const rc = await vm.interpret(`import "std/signal" for Signal
var box = WireBoxes.make()
var rang = []
box.onOuter {
  box.onRing {|n| rang.add(n) }
  System.print("outer")
}
var go = Signal.new(false)
Signal.effect {
  if (go.value) {
    box.ring()
    System.print("rung")
  }
}
go.set(true)
`);
        expect(vm.errors()).toEqual([]);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("outer\nrung\n");
        await ring(1);
        await vm.interpret("System.print(rang)");
        expect(vm.output()).toBe("outer\nrung\n[1]\n");
        // Its owner unloads: the Ring block goes with it.
        outerOwner.abort();
        await new Promise((r) => setTimeout(r, 0));
        await ring(2);
        await vm.interpret("System.print(rang)");
        expect(vm.output()).toBe("outer\nrung\n[1]\n[1]\n");
      } finally {
        await vm.dispose();
        binding.dispose();
      }
    });
  }
});
