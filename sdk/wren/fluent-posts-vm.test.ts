// A fluent method (one returning `this` in TypeScript) answers nothing, so
// its generated binding is a one-way post, like a property setter: the
// fiber never parks on it, a host-side failure is the run's error at the
// line that called it while the program goes on, and a waited read after
// it sees what it did, inside a reactive flush and outside one.

import { describe, expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";

const THREADS = ["main", "worker"] as const;

describe("a fluent method is a one-way post", () => {
  test("the fiber does not wait for the page to answer it", async () => {
    // The host never answers `z`: a waited call would park the fiber for
    // good, and the program would never print.
    const vm = await createTestVM({
      thread: "main",
      stdlib: true,
      methods: { "gui/toolkit.Widget.z": () => new Promise<never>(() => {}) },
    });
    try {
      const rc = await Promise.race([
        vm.interpret('import "gui/toolkit" for Box\nBox.new().z(3)\nSystem.print("after")'),
        new Promise<string>((resolve) => setTimeout(() => resolve("parked"), 2000)),
      ]);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("after\n");
    } finally {
      vm.dispose();
    }
  });

  for (const thread of THREADS)
    test(`a failure is reported at the caller's line and the program goes on (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/toolkit" for Box
var b = Box.new()
b.child(b)
System.print("after")
`);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("after\n");
        // Reported like any runtime error: the message, then the frames
        // from the binding out to the line that called it.
        const errors = vm.errors();
        expect(errors[0]).toMatchObject({
          type: 1,
          message: "gui/toolkit.Widget.child: widget cycle",
        });
        expect(
          errors.slice(1).some((e) => e.type === 2 && e.module === "main" && e.line === 3),
        ).toBe(true);
      } finally {
        vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`a read after it sees it, inside a reactive flush and outside one (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/toolkit" for Box
import "std/signal" for Signal
var b = Box.new()
var c = Box.new()
b.child(c)
System.print(Object.same(c.parent, b))
var go = Signal.new(false)
var d = Box.new()
Signal.effect {
  if (go.value) {
    c.child(d)
    System.print(Object.same(d.parent, c))
  }
}
go.set(true)
`);
        expect(vm.errors()).toEqual([]);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("true\ntrue\n");
      } finally {
        vm.dispose();
      }
    });
});
