// Scribe's error line attribution against the REAL Wren VM + stdlib: the
// records are whatever createVM delivers, not hand-written frames. Each case
// checks the editor mark and the transcript's `main:N:` label together.

import { describe, expect, test } from "bun:test";
import { createTestVM, tick, type TestVM } from "../../wren/test-vm.ts";
import { stub, type ServiceBinding } from "../../wren/bindings/define.ts";
import { bindHost } from "../../wren/bindings/dispatch.ts";
import { VFS } from "../../wren/stdlib/vfs.ts";
import {
  createWrenErrorPrinter,
  wrenErrorsToDiagnostics,
  type WrenErrorRecord,
} from "../../wren/diagnostics.ts";

function printed(records: readonly WrenErrorRecord[]): string[] {
  const p = createWrenErrorPrinter();
  return [...records.flatMap((r) => p.push(r)), ...p.flush()];
}

function marks(vm: TestVM): number[] {
  return wrenErrorsToDiagnostics(vm.errors()).map((d) => d.line);
}

describe.each(["main", "worker"] as const)("%s backend", (thread) => {
  async function vmWith(...stubs: ServiceBinding[]) {
    return createTestVM({ thread, stdlib: true, methods: bindHost(stubs).methods });
  }

  test("a host rejection inside VFS.read marks the user's call line", async () => {
    const vm = await vmWith(
      stub(VFS, {
        read: () => {
          throw new Error("ENOENT: /no/such/file.txt");
        },
      }),
    );
    const src =
      'var a = 1\nvar t = VFS.read("/no/such/file.txt")\nSystem.print(t)\nSystem.print(a)\n';
    expect(await vm.interpret(src)).toBe(2);
    expect(marks(vm)).toEqual([2]);
    const lines = printed(vm.errors());
    expect(lines[0]).toBe("main:2: ENOENT: /no/such/file.txt");
    // The library frames keep their own (bootstrap) lines, under their own label.
    expect(lines).toContain("stdlib:13: checked_(_)");
    expect(lines.at(-1)).toBe("main:2: (script)");
    vm.dispose();
  });

  test("a validation failure inside App.launch marks the user's call line", async () => {
    const vm = await vmWith();
    expect(await vm.interpret('System.print("start")\nApp.launch(42)\n\n\n')).toBe(2);
    expect(marks(vm)).toEqual([2]);
    expect(printed(vm.errors())[0]).toBe("main:2: Expected 'String' argument for 'id'");
    vm.dispose();
  });

  test("an error raised in user code keeps its own line", async () => {
    const vm = await vmWith();
    expect(await vm.interpret("var z = null\n\n\n\nz.explode()\n")).toBe(2);
    expect(marks(vm)).toEqual([5]);
    expect(printed(vm.errors())).toEqual([
      "main:5: Null does not implement 'explode()'.",
      "main:5: (script)",
    ]);
    vm.dispose();
  });

  test("a user method named like a stdlib method is attributed to the user", async () => {
    const vm = await vmWith();
    expect(
      await vm.interpret("class Foo {\n  static read(x) { x.explode() }\n}\nFoo.read(3)\n"),
    ).toBe(2);
    expect(vm.errors().slice(1)).toEqual([
      { type: 2, module: "main", line: 2, message: "read(_)" },
      { type: 2, module: "main", line: 4, message: "(script)" },
    ]);
    expect(marks(vm)).toEqual([2]);
    vm.dispose();
  });

  test("a closure that calls into the stdlib is marked inside the closure", async () => {
    const vm = await vmWith(
      stub(VFS, {
        read: () => {
          throw new Error("ENOENT");
        },
      }),
    );
    expect(await vm.interpret('var f = Fn.new { VFS.read("/x") }\n\nf.call()\n')).toBe(2);
    expect(marks(vm)).toEqual([1]);
    expect(printed(vm.errors())[0]).toBe("main:1: ENOENT");
    vm.dispose();
  });

  test("a compile error still marks its line", async () => {
    const vm = await vmWith();
    expect(await vm.interpret("var a = 1\nvar b = 2\nvar c = )\n")).toBe(1);
    expect(marks(vm)).toEqual([3]);
    expect(printed(vm.errors())[0]).toStartWith("main:3: Error at ')'");
    vm.dispose();
  });

  test("an error raised in stdlib glue with no user frame is not marked", async () => {
    const vm = await vmWith();
    // BusDispatch_.fire calls the handler with ONE argument; a two-parameter
    // handler fails inside fire before any user code runs. The dispatch stub
    // is library glue, so no frame of this error is the user's.
    expect(
      await vm.interpret('Bus.on("script.ping", Fn.new {|a, b| a })\nBus.emit("script.ping", 1)\n'),
    ).toBe(0);
    for (let i = 0; i < 5 && vm.errors().length === 0; i++) await tick();
    const errs = vm.errors();
    expect(errs[0]?.type).toBe(1);
    expect(errs.slice(1).every((e) => e.module === "stdlib")).toBe(true);
    expect(marks(vm)).toEqual([]);
    expect(printed(errs)[0]).toBe(errs[0]!.message);
    vm.dispose();
  });

  test("a shebang line survives the user-line offset", async () => {
    const vm = await vmWith();
    expect(await vm.interpret("#!/usr/bin/env wren\nSystem.print(1)\nnull.x\n")).toBe(2);
    expect(vm.output()).toBe("1\n");
    expect(marks(vm)).toEqual([3]);
    vm.dispose();
  });
});
