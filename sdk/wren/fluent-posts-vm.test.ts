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
        new Promise<string>((resolve) =>
          setTimeout(() => {
            resolve("parked");
          }, 2000),
        ),
      ]);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("after\n");
    } finally {
      await vm.dispose();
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
        // Tagged as a post's, on both VMs: not what stops a fiber.
        expect(errors[0]).toMatchObject({
          type: 1,
          message: "gui/toolkit.Widget.child: widget cycle",
          post: true,
        });
        expect(
          errors.slice(1).some((e) => e.type === 2 && e.module === "main" && e.line === 3),
        ).toBe(true);
      } finally {
        await vm.dispose();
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
        await vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`a block close() fires runs inside it, never lost (${thread})`, async () => {
      // close() was a post that fired Unload synchronously on the page; on a
      // main-thread VM its blocks were once held on a parked call nobody
      // waited on, and lost. close() now awaits its Unload (as load() awaits
      // its Load): the block runs inside the call, before it returns, on
      // both VMs.
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/toolkit" for Window
var form = Window.new()
form.onLoad {|e| System.print("load") }
form.onUnload {|e| System.print("unload") }
form.load()
System.print("after load")
form.close()
System.print("after close")
`);
        expect(rc).toBe(0);
        for (let i = 0; i < 50 && !vm.output().includes("unload"); i++)
          await new Promise((resolve) => setTimeout(resolve, 10));
        expect(vm.errors()).toEqual([]);
        expect(vm.output()).toBe("load\nafter load\nunload\nafter close\n");
      } finally {
        await vm.dispose();
      }
    });
});
