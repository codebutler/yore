// PROOF OF CONCEPT (executed half) — see wren-bindings-descriptor.poc.ts for
// the descriptor DSL and the type-level assertions. Not product code.
//
// Run: bun test scripts/poc/wren-bindings-descriptor.poc.test.ts

import { describe, expect, test } from "bun:test";
import { createTestVM } from "../../js/wren/test-vm.ts";
import { Button, dispatcher, implement, wrenClass } from "./wren-bindings-descriptor.poc.ts";

describe("wren bindings PoC", () => {
  test("the emitted class round-trips props, arity overloads and returns on the real VM", async () => {
    const state = {
      caption: "OK",
      enabled: true,
      backColor: null as string | null,
      moved: [] as unknown[],
    };
    const impl = implement(Button, {
      props: {
        name: { get: () => "Button1" },
        caption: { get: () => state.caption, set: (v) => (state.caption = v) },
        enabled: { get: () => state.enabled, set: (v) => (state.enabled = v) },
        backColor: { get: () => state.backColor, set: (v) => (state.backColor = v) },
      },
      methods: {
        setFocus: () => {},
        move: (a) => {
          state.moved.push([a.left, a.top, a.width, a.height]);
        },
        describe: ({ prefix }) => `${prefix}${state.caption}`,
      },
      wire: () => {},
    });
    const vm = await createTestVM({
      stdlib: true,
      library: wrenClass(Button),
      methods: dispatcher(Button, impl),
    });
    try {
      const rc = await vm.interpret(`
        var b = Button.new_("c1")
        b.caption = "Go"
        b.enabled = false
        b.move(1, 2)
        b.move(3, 4, 50)
        b.move(5, 6, 70, 80)
        System.print(b.describe("> "))
        System.print(b.name)
      `);
      expect(vm.errors()).toEqual([]);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("> Go\nButton1\n");
      expect(state.enabled).toBe(false);
      expect(state.moved).toEqual([
        [1, 2, undefined, undefined],
        [3, 4, 50, undefined],
        [5, 6, 70, 80],
      ]);
    } finally {
      vm.dispose();
    }
  });

  test("a type error from the host surfaces as a Wren runtime error on the caller's line", async () => {
    const impl = implement(Button, {
      props: {
        name: { get: () => "B" },
        caption: { get: () => "", set: () => {} },
        enabled: { get: () => true, set: () => {} },
        backColor: { get: () => null, set: () => {} },
      },
      methods: { setFocus: () => {}, move: () => {}, describe: () => "" },
      wire: () => {},
    });
    const vm = await createTestVM({
      stdlib: true,
      library: wrenClass(Button),
      methods: dispatcher(Button, impl),
    });
    try {
      const rc = await vm.interpret(`var b = Button.new_("c1")\nb.enabled = "yes"`);
      expect(rc).toBe(2);
      const runtime = vm.errors().find((e) => e.type === 1);
      expect(runtime?.message).toContain("Button.enabled must be a boolean.");
      // Library frames (the generated setter) and the user's line 2 both appear;
      // the plan's user-line attribution picks the innermost non-library frame.
      expect(vm.errors().some((e) => e.type === 2 && e.line === 2)).toBe(true);
    } finally {
      vm.dispose();
    }
  });
});
