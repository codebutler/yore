// A foreign method that asks for more slots than the fiber's stack holds
// (wrenEnsureSlots) makes the VM reallocate the stack, which moves it. The
// fork's interpreter used to keep its pointer to the running frame's slots
// from before the call, so the frame went on reading and writing its locals
// in the freed stack until the next call reloaded it (codebutler/wren#17).
// The string-list encoder (wren_host.c's fn_encode_lists) asks for 9 slots,
// three more than its arguments, so whether it grows the stack depends on how
// deep the call sits in a fresh fiber's stack. These tests try every depth in
// a range, so some calls land at the edge of the stack's capacity. They run
// the vendored wasm, so they fail if vendor/wren was built from a fork commit
// without the fix.

import { afterEach, describe, expect, test } from "bun:test";
import { createTestVM, type TestVM } from "./test-vm.ts";

const DEPTHS = 64;

// Each depth runs in its own fiber, whose stack starts small: growing a small
// block moves it. The local is written straight after the foreign call, before
// any other call could reload the frame, and read back after one.
const PROGRAM = `
class Probe {
  static at(depth) {
    if (depth > 0) return at(depth - 1)
    var keep = "before"
    var frame = RawHost_.encodeLists("w", "{}", [["a", "b"]], ["n"], null)
    keep = "after"
    Fn.new {}.call()
    return frame is String && keep == "after"
  }

  // The same through Host.encodeLists, which returns the foreign method's
  // result: a stale frame returned the receiver in its place.
  static through(depth) {
    if (depth > 0) return through(depth - 1)
    return Host.encodeLists("w", "{}", [["a"]], ["n"], null)
  }
}

var bad = []
for (depth in 0...${String(DEPTHS)}) {
  if (!Fiber.new { Probe.at(depth) }.call()) bad.add("at %(depth)")
  if (!(Fiber.new { Probe.through(depth) }.call() is String)) bad.add("through %(depth)")
}
System.print(bad.isEmpty ? "ok" : bad.join(", "))
`;

const vms: TestVM[] = [];
afterEach(async () => {
  for (const vm of vms.splice(0)) await vm.dispose();
});

describe.each(["main", "worker"] as const)("%s backend", (thread) => {
  test("a foreign call that grows the stack leaves the caller's locals intact", async () => {
    const vm = await createTestVM({ thread });
    vms.push(vm);
    expect(await vm.interpret(PROGRAM)).toBe(0);
    expect(vm.errors()).toEqual([]);
    expect(vm.output().trim()).toBe("ok");
  });
});
