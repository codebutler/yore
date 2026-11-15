// Additional parity coverage for the C parser and synchronous error handoff.
import { expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";

for (const thread of ["main", "worker"] as const) {
  test(`host results preserve deep fallback and escaped NUL (${thread})`, async () => {
    const vm = await createTestVM({ thread, stdlib: true });
    try {
      const rc = await vm.interpret(`
var deep = "0"
for (i in 0...70) deep = "[" + deep + "]"
System.print(Object.same(RawHost_.parse(deep), RawHost_))
System.print(JSON_.stringify(Host.parse(deep)) == deep)
var nul = Host.parse(${JSON.stringify(JSON.stringify("a\0b"))})
System.print(nul.bytes.toList.toString == "[97, 0, 98]")
`);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("true\n".repeat(3));
      expect(vm.errors()).toEqual([]);
    } finally {
      await vm.dispose();
    }
  });

  test(`a failed waited call is caught once and the next call succeeds (${thread})`, async () => {
    const seen: string[] = [];
    const vm = await createTestVM({
      thread,
      methods: {
        fail: () => {
          seen.push("fail");
          throw new Error("text failed");
        },
        ok: () => {
          seen.push("ok");
          return "done";
        },
      },
      binMethods: {
        fail: () => {
          seen.push("bin fail");
          throw new Error("bytes failed");
        },
        ok: () => {
          seen.push("bin ok");
          return new Uint8Array([65, 0, 66]);
        },
      },
    });
    try {
      expect(
        await vm.interpret(`
var f = Fiber.new { Host.call("fail", "") }
f.try()
System.print(f.error)
System.print(Host.call("ok", ""))
var g = Fiber.new { Host.callBin("fail", "") }
g.try()
System.print(g.error)
System.print(Host.callBin("ok", "").bytes.toList)
`),
      ).toBe(0);
      expect(vm.output()).toBe("text failed\ndone\nbytes failed\n[65, 0, 66]\n");
      expect(seen).toEqual(["fail", "ok", "bin fail", "bin ok"]);
      expect(vm.errors()).toEqual([]);
    } finally {
      await vm.dispose();
    }
  });
}
