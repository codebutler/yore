// Scribe's error line attribution against the REAL Wren VM + stdlib: the
// records are whatever createVM delivers, not hand-written frames. Each case
// checks the editor mark and the transcript's `main:N:` label together.

import { describe, expect, test } from "bun:test";
import { createTestVM, type TestVM } from "../../sdk/wren/test-vm.ts";
import { stub, type ServiceBinding } from "../../sdk/wren/bindings/define.ts";
import { bindHost } from "../../sdk/wren/bindings/dispatch.ts";
import { Files } from "../../sdk/wren/generated/system/files/Files.ts";
import {
  createWrenErrorPrinter,
  wrenErrorsToDiagnostics,
  type WrenErrorRecord,
} from "../../sdk/wren/diagnostics.ts";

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

  test("a host rejection inside Files.read marks the user's call line", async () => {
    const vm = await vmWith(
      stub(Files, {
        read: () => {
          throw new Error("ENOENT: /no/such/file.txt");
        },
      }),
    );
    const src =
      'import "system/files" for Files\nvar a = 1\nvar t = Files.read("/no/such/file.txt")\nSystem.print(t)\nSystem.print(a)\n';
    expect(await vm.interpret(src)).toBe(2);
    expect(marks(vm)).toEqual([3]);
    const lines = printed(vm.errors());
    expect(lines[0]).toBe("main:3: ENOENT: /no/such/file.txt");
    // The library frames keep their own (bootstrap) lines, under their own label.
    expect(lines).toContain("stdlib:13: checked_(_)");
    expect(lines.at(-1)).toBe("main:3: (script)");
    await vm.dispose();
  });

  test("a validation failure inside Apps.launch marks the user's call line", async () => {
    const vm = await vmWith();
    expect(
      await vm.interpret(
        'import "system/scripting/apps" for Apps\nSystem.print("start")\nApps.launch(42)\n\n\n',
      ),
    ).toBe(2);
    expect(marks(vm)).toEqual([3]);
    expect(printed(vm.errors())[0]).toBe("main:3: Expected 'String' argument for 'id'");
    await vm.dispose();
  });

  test("an error raised in user code keeps its own line", async () => {
    const vm = await vmWith();
    expect(await vm.interpret("var z = null\n\n\n\nz.explode()\n")).toBe(2);
    expect(marks(vm)).toEqual([5]);
    expect(printed(vm.errors())).toEqual([
      "main:5: Null does not implement 'explode()'.",
      "main:5: (script)",
    ]);
    await vm.dispose();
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
    await vm.dispose();
  });

  test("a closure that calls into the stdlib is marked inside the closure", async () => {
    const vm = await vmWith(
      stub(Files, {
        read: () => {
          throw new Error("ENOENT");
        },
      }),
    );
    expect(
      await vm.interpret(
        'import "system/files" for Files\nvar f = Fn.new { Files.read("/x") }\n\nf.call()\n',
      ),
    ).toBe(2);
    expect(marks(vm)).toEqual([2]);
    expect(printed(vm.errors())[0]).toBe("main:2: ENOENT");
    await vm.dispose();
  });

  test("a compile error still marks its line", async () => {
    const vm = await vmWith();
    expect(await vm.interpret("var a = 1\nvar b = 2\nvar c = )\n")).toBe(1);
    expect(marks(vm)).toEqual([3]);
    expect(printed(vm.errors())[0]).toStartWith("main:3: Error at ')'");
    await vm.dispose();
  });

  test("a block of the wrong arity is refused at the user's call, not later in glue", async () => {
    const vm = await vmWith();
    // Bus.on's handler takes one argument. The generated class checks the
    // block when it is handed over, so the error is the user's call line;
    // the frames inside the library (`stdlib`, the `scripting/bus` module)
    // are not marked.
    expect(
      await vm.interpret(
        'import "system/scripting/bus" for Bus\nBus.on("script.ping", Fn.new {|a, b| a })\nBus.emit("script.ping", 1)\n',
      ),
    ).toBe(2);
    const errs = vm.errors();
    expect(errs[0]?.message).toContain("'handler'");
    expect(errs.map((e) => e.module)).toContain("system/scripting/bus");
    expect(marks(vm)).toEqual([2]);
    await vm.dispose();
  });

  test("a shebang line survives the user-line offset", async () => {
    const vm = await vmWith();
    expect(await vm.interpret("#!/usr/bin/env wren\nSystem.print(1)\nnull.x\n")).toBe(2);
    expect(vm.output()).toBe("1\n");
    expect(marks(vm)).toEqual([3]);
    await vm.dispose();
  });
});
