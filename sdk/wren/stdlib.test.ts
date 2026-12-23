import { required as requireFixture } from "../std/testing/required.ts";
// First executed tests for the Wren stdlib (sdk/wren/stdlib/). These
// boot the REAL bootstrap — hostSource + json-parser.wren + ensure.wren + the rest,
// and the generated modules a program imports — and stub only the host
// members a given test exercises (`hosts.bindings`), so an override wins
// without the DOM-backed original ever being called.

import { describe, test, expect } from "bun:test";
import { createTestVM as createVMForTest } from "./test-vm.ts";
import { stub } from "./bindings/define.ts";
import { Files } from "./generated/system/files/Files.ts";
import { Clipboard } from "./generated/system/clipboard/Clipboard.ts";
import { Time as TimeDesc } from "./generated/std/time/Time.ts";
import {
  APPS_MODULE,
  DESKTOP_OWN_REFUSED,
  loadStdlibModules,
  loadStdlibSource,
  standaloneErrors,
  stdlibBindings,
  stdlibModuleNames,
} from "./stdlib.ts";
import { GENERATED_MODULES } from "./generated/index.ts";
import { STDLIB_MODULE_FILES } from "./stdlib-files.ts";
import { emit as busEmit } from "../system/bus.ts";
import { until } from "./test-vm.ts";

describe.each(["main", "worker"] as const)("%s backend", (thread) => {
  const createTestVM = (opts: Parameters<typeof createVMForTest>[0] = {}) =>
    createVMForTest({ ...opts, thread });

  test("JSON round-trips values through pure Wren", async () => {
    const vm = await createTestVM({ stdlib: true });
    const rc = await vm.interpret(`
    import "std/json" for JSON
    var original = { "name": "pc", "n": 42, "ok": true, "list": [1, 2, 3], "nil": null }
    var round = JSON.parse(JSON.stringify(original))
    System.print(round["name"])
    System.print(round["n"])
    System.print(round["ok"])
    System.print(round["list"][2])
    System.print(round["nil"])
    System.print(JSON.stringify([1, "two", false]))
  `);
    expect(rc).toBe(0);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("pc\n42\ntrue\n3\nnull\n" + '[1,"two",false]\n');
    await vm.dispose();
  });

  test("JSON.parse handles nesting, escapes and whitespace", async () => {
    const vm = await createTestVM({ stdlib: true });
    await vm.interpret(`
    import "std/json" for JSON
    var v = JSON.parse("  { \\"a\\": { \\"b\\": [10, -2.5] }, \\"s\\": \\"x\\\\ny\\" }  ")
    System.print(v["a"]["b"][1])
    System.print(v["s"].count)
  `);
    expect(vm.output()).toBe("-2.5\n3\n");
    await vm.dispose();
  });

  test("JSON.parse accepts and rejects exactly what JavaScript's JSON.parse does", async () => {
    // RFC 8259 edge cases. JavaScript's JSON.parse is the oracle: Wren must
    // accept the same texts, and what it builds must write back out as an
    // equal value.
    const cases = [
      '{"a": [1, 2.5, -3e2, 0, -0.5E+1, 1e-2], "b": {"c": null}, "t": true, "f": false}',
      "[]",
      "{}",
      " \t\r\n42\n",
      '"x"',
      '"\\u00e9\\u00C9 \\/ \\" \\\\ \\b\\f\\n\\r\\t"',
      '"\\ud83d\\ude00 caf\u00e9 \u65e5\u672c"',
      '[[[]], [{}], [{"": ""}]]',
      "[1, 2 3]",
      "1 2",
      "[1,]",
      '{"a":1,}',
      '{"a" 1}',
      "{a: 1}",
      "01",
      "-01",
      "1.",
      ".5",
      "-",
      "1e",
      "1e+",
      "+1",
      "0x10",
      '"a\tb"',
      '"\\x"',
      '"\\u12"',
      '"\\u12G4"',
      '"unterminated',
      "",
      "[",
      '{"a": }',
      "nul",
      "True",
      "[1] x",
      "// no comments",
      "[,1]",
      '{"a":1 "b":2}',
    ];
    const vm = await createTestVM({ stdlib: true });
    const rc = await vm.interpret(`
    import "std/json" for JSON
    var cases = JSON.parse(${JSON.stringify(JSON.stringify(cases))})
    for (text in cases) {
      var f = Fiber.new { JSON.stringify(JSON.parse(text)) }
      var out = f.try()
      System.print(f.error == null ? "ok " + out : "err")
    }
  `);
    expect(rc).toBe(0);
    expect(vm.errors()).toEqual([]);
    const lines = vm.output().trimEnd().split("\n");
    expect(lines.length).toBe(cases.length);
    cases.forEach((text, i) => {
      let want: unknown;
      try {
        want = JSON.parse(text);
      } catch {
        expect([text, lines[i]]).toEqual([text, "err"]);
        return;
      }
      expect(lines[i].startsWith("ok ")).toBe(true);
      expect([text, JSON.parse(lines[i].slice(3))]).toEqual([text, want]);
    });
    await vm.dispose();
  });

  test("JSON: lone surrogates decode to U+FFFD; nan and infinity write as null", async () => {
    const vm = await createTestVM({ stdlib: true });
    await vm.interpret(`
    import "std/json" for JSON
    System.print(JSON.parse("\\"\\\\ud83d!\\"") == "\\uFFFD!")
    System.print(JSON.stringify([1 / 0, -1 / 0, 0 / 0]))
  `);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("true\n[null,null,null]\n");
    await vm.dispose();
  });

  test("Host.callJSON encodes the arg and decodes the result", async () => {
    const seen: string[] = [];
    const vm = await createTestVM({
      stdlib: true,
      methods: {
        "test.echo": (json) => {
          seen.push(json);
          const got: unknown = JSON.parse(json);
          return JSON.stringify({ got });
        },
      },
    });
    await vm.interpret('System.print(Host.callJSON("test.echo", [1, "two"])["got"][1])');
    expect(seen).toEqual(['[1,"two"]']);
    expect(vm.output()).toBe("two\n");
    await vm.dispose();
  });

  test("a generated class is in scope only where the program imports it", async () => {
    const vm = await createTestVM({ stdlib: true });
    expect(await vm.interpret("System.print(Time)")).toBe(1);
    expect(vm.errors()[0]?.message).toBe("Error at 'Time': Variable is used but not defined.");
    vm.reset();
    expect(await vm.interpret('import "std/time" for Time\nSystem.print(Time)')).toBe(0);
    expect(vm.output()).toBe("Time\n");
    await vm.dispose();
  });

  test("Time.now and Time.sleep go through their generated host methods", async () => {
    const slept: number[] = [];
    const vm = await createTestVM({
      stdlib: true,
      hosts: {
        bindings: [
          stub(TimeDesc, {
            now: () => 1_700_000_000_000,
            sleep: ({ ms }) => void slept.push(ms),
          }),
        ],
      },
    });
    const rc = await vm.interpret(
      'import "std/time" for Time\nSystem.print(Time.now())\nTime.sleep(25)\n',
    );
    expect(rc).toBe(0);
    expect(vm.output()).toBe("1700000000000\n");
    expect(slept).toEqual([25]);
    await vm.dispose();
  });

  test("Ensure aborts the fiber before a bad arg reaches the host", async () => {
    const slept: unknown[] = [];
    const vm = await createTestVM({
      stdlib: true,
      hosts: { bindings: [stub(TimeDesc, { sleep: ({ ms }) => void slept.push(ms) })] },
    });
    expect(await vm.interpret('import "std/time" for Time\nTime.sleep("soon")')).toBe(2);
    expect(slept).toEqual([]);
    const errs = vm.errors();
    // Fiber.abort only renders a string. Ensure aborts `message`, not the
    // ArgumentError object, or the embedder would see "[error object]".
    expect(errs[0]).toEqual({
      type: 1,
      module: "",
      line: -1,
      message: "Expected 'Num' argument for 'ms'",
    });
    // Ensure's frames are the bootstrap's ("stdlib"), the generated method's
    // its module's ("std/time"); the user's call site stays main:2.
    const frames = errs.slice(1).map((e) => `${e.module} ${e.message}`);
    expect(frames).toEqual([
      "stdlib raise()",
      "stdlib argumentError(_)",
      "stdlib type(_,_,_)",
      "stdlib num(_,_)",
      "std/time sleep(_)",
      "main (script)",
    ]);
    expect(requireFixture(errs.at(-1), "stdlib.test.ts:209: expected errs.at(-1)").line).toBe(2);
    await vm.dispose();
  });

  test("Clipboard reads and writes through the host", async () => {
    let board = "copied";
    const vm = await createTestVM({
      stdlib: true,
      hosts: {
        bindings: [
          stub(Clipboard, {
            read: () => board,
            write: ({ text }) => {
              board = text;
            },
          }),
        ],
      },
    });
    await vm.interpret(
      'import "system/clipboard" for Clipboard\nSystem.print(Clipboard.read())\nClipboard.write("pasted")\n',
    );
    expect(vm.output()).toBe("copied\n");
    expect(board).toBe("pasted");
    // Ensure guards the write side too.
    vm.reset();
    expect(await vm.interpret("Clipboard.write(7)")).toBe(2);
    expect(board).toBe("pasted");
    await vm.dispose();
  });

  test("Runtime reports the embedder metadata scripts branch on", async () => {
    const vm = await createTestVM({ stdlib: true });
    await vm.interpret(`
    import "std/json" for JSON
    System.print(Runtime.NAME)
    System.print(Runtime.hasModule("system/files"))
    System.print(Runtime.hasModule("sockets"))
    System.print(JSON.parse(JSON.stringify(Runtime.details))["wrenVersion"])
  `);
    expect(vm.output()).toBe("pc\ntrue\nfalse\n0.4.0\n");
    await vm.dispose();
  });
});

describe("refuseUnfaked", () => {
  test("a binding whose impl IS the generated one has every member refused", async () => {
    const { GENERATED_BINDINGS } = await import("./generated/host.ts");
    const generated = requireFixture(
      GENERATED_BINDINGS.find((b) => b.desc.name === "Appearance"),
      'stdlib.test.ts:257: expected GENERATED_BINDINGS.find((b) => b.desc.name === "Appearance")',
    );
    const impl = generated.impl as Record<string, (...a: unknown[]) => unknown>;
    const original = impl.setAccent;
    const calls: unknown[] = [];
    impl.setAccent = (...a: unknown[]) => void calls.push(a);
    try {
      const vm = await createVMForTest({
        stdlib: true,
        hosts: { bindings: [generated], refuseUnfaked: "all" },
      });
      const rc = await vm.interpret(
        'import "system/appearance" for Appearance\nAppearance.setAccent("blue")',
      );
      expect(rc).not.toBe(0);
      expect(vm.errors()[0]?.message).toBe(
        "Appearance.setAccent is not available in a design preview",
      );
      expect(calls).toEqual([]);
      await vm.dispose();
    } finally {
      impl.setAccent = original;
    }
  });

  test("a member a replacing fake leaves out says it has no stand-in", async () => {
    const vm = await createVMForTest({
      stdlib: true,
      hosts: { bindings: [stub(Clipboard, { read: () => "x" })], refuseUnfaked: "all" },
    });
    const rc = await vm.interpret('import "system/clipboard" for Clipboard\nClipboard.write("y")');
    expect(rc).not.toBe(0);
    expect(vm.errors()[0]?.message).toBe("Clipboard.write has no stand-in in a design preview");
    // The member it has still answers.
    expect(
      await vm.interpret('import "system/clipboard" for Clipboard\nSystem.print(Clipboard.read())'),
    ).toBe(0);
    expect(vm.output()).toBe("x\n");
    await vm.dispose();
  });
});

describe('refuseUnfaked: "desktop" (the Tests panel)', () => {
  test("system/ and net/ are refused, std/, gui/ and lib/ are not", async () => {
    const vm = await createVMForTest({
      stdlib: true,
      hosts: { bindings: [], refuseUnfaked: "desktop" },
    });
    expect(
      await vm.interpret('import "system/appearance" for Appearance\nAppearance.setAccent("blue")'),
    ).not.toBe(0);
    expect(vm.errors()[0]?.message).toBe("Appearance.setAccent is not available in a test run");
    const ok = await vm.interpret(
      [
        'import "std/time" for Time',
        'import "gui/toolkit" for Text, Window',
        'import "lib/markdown" for Markdown',
        "System.print(Time.now() > 0)",
        'System.print(Window.new().title("x").getTitle())',
        'System.print(Markdown.toHtml("# x").count > 0)',
      ].join("\n"),
    );
    expect(ok).toBe(0);
    expect(vm.output()).toBe("true\nx\ntrue\n");
    await vm.dispose();
  });

  test("gui/ members are not refused; installing a disc is", async () => {
    const vm = await createVMForTest({
      stdlib: true,
      hosts: { bindings: [], refuseUnfaked: "desktop" },
    });
    // It lists through the files of the environment it is shown in.
    expect(await vm.interpret('import "gui/lists" for FileList\nFileList.new()')).toBe(0);
    expect(
      await vm.interpret('import "system/program" for Program\nProgram.disc("sample")'),
    ).not.toBe(0);
    expect(vm.errors()[0]?.message).toBe("Program.disc is not available in a test run");
    await vm.dispose();
  });

  test("a member a partial fake shares with the real service is refused", async () => {
    const { GENERATED_BINDINGS } = await import("./generated/host.ts");
    const real = requireFixture(
      GENERATED_BINDINGS.find((b) => b.desc.name === "Clipboard"),
      'stdlib.test.ts:339: expected GENERATED_BINDINGS.find((b) => b.desc.name === "Clipboard")',
    );
    const impl = real.impl as Record<string, (...a: unknown[]) => unknown>;
    const original = impl.write;
    const calls: unknown[] = [];
    impl.write = (...a: unknown[]) => void calls.push(a);
    try {
      const vm = await createVMForTest({
        stdlib: true,
        hosts: {
          bindings: [stub(Clipboard, { ...impl, read: () => "fake" })],
          refuseUnfaked: "desktop",
        },
      });
      expect(
        await vm.interpret('import "system/clipboard" for Clipboard\nClipboard.write("y")'),
      ).not.toBe(0);
      expect(vm.errors()[0]?.message).toBe("Clipboard.write is not available in a test run");
      expect(calls).toEqual([]);
      await vm.dispose();
    } finally {
      impl.write = original;
    }
  });

  test("every member refused by name names a host member that exists", async () => {
    const made = await stdlibBindings({});
    for (const wire of DESKTOP_OWN_REFUSED) expect(Object.keys(made.methods)).toContain(wire);
    made.dispose();
  });
});

describe.each(["main", "worker"] as const)("%s member refusal", (thread) => {
  test("an embedder can revoke a host member after boot, including positional posts", async () => {
    let booting = true;
    const vm = await createVMForTest({
      thread,
      stdlib: true,
      hosts: {
        bindings: [],
        refuseMember: () => (booting ? null : "is not available after boot"),
      },
    });
    try {
      expect(
        await vm.interpret('import "gui/pictures" for Canvas\nvar canvas = Canvas.new()'),
      ).toBe(0);
      booting = false;
      expect(await vm.interpret("canvas.animate(true)")).toBe(0);
      expect(
        vm
          .errors()
          .some((e) => e.post && e.message.endsWith("Canvas.animate is not available after boot")),
      ).toBe(true);
      vm.reset();
      expect(await vm.interpret("canvas.getAnimate()")).not.toBe(0);
      expect(vm.errors()[0]?.message).toBe("Canvas.getAnimate is not available after boot");
      vm.reset();
      expect(
        await vm.interpret(
          'import "std/color" for Color\nSystem.print(Color.rgb(255, 0, 0).toString)',
        ),
      ).toBe(0);
      expect(vm.output()).toBe("#ff0000\n");
    } finally {
      await vm.dispose();
    }
  });

  test("a member allowance cannot bypass the existing sandbox policy", async () => {
    const vm = await createVMForTest({
      thread,
      stdlib: true,
      hosts: { bindings: [], refuseUnfaked: "desktop", refuseMember: () => null },
    });
    try {
      expect(
        await vm.interpret('import "system/program" for Program\nProgram.disc("sample")'),
      ).not.toBe(0);
      expect(vm.errors()[0]?.message).toBe("Program.disc is not available in a test run");
      vm.reset();
      expect(
        await vm.interpret('import "system/clipboard" for Clipboard\nClipboard.read()'),
      ).not.toBe(0);
      expect(vm.errors()[0]?.message).toBe("Clipboard.read is not available in a test run");
    } finally {
      await vm.dispose();
    }
  });
});

describe.each(["main", "worker"] as const)("%s binary member refusal", (thread) => {
  test("a refused binary call never reaches the supplied implementation", async () => {
    const calls: unknown[] = [];
    const vm = await createVMForTest({
      thread,
      stdlib: true,
      hosts: {
        bindings: [
          stub(Files, {
            writeBlob: (args) => {
              calls.push(args);
              throw new Error("escaped");
            },
          }),
        ],
        refuseMember: () => "is refused by this embedder",
      },
    });
    try {
      expect(
        await vm.interpret(
          'import "system/files" for Files\nFiles.writeBlob("/Home/probe.bin", "bytes")',
        ),
      ).not.toBe(0);
      expect(vm.errors()[0]?.message).toBe("Files.writeBlob is refused by this embedder");
      expect(calls).toEqual([]);
    } finally {
      await vm.dispose();
    }
  });
});

// A packaged program carries some generated modules (GeneratedBindingsSource
// .modules); the hand-written ones always come along. These are the pure
// halves; the VM half runs in a realm of its own (reduced-modules-vm.test.ts).
describe("carried modules", () => {
  const handWritten = Object.keys(STDLIB_MODULE_FILES);
  const carried = ["std/color", "system/program"];

  test("every module is listed when no carried set is given", () => {
    expect(stdlibModuleNames()).toEqual(
      [...GENERATED_MODULES.map((m) => m.path), ...handWritten, APPS_MODULE].sort(),
    );
  });

  test("a carried set lists its generated modules and the hand-written ones", () => {
    expect(stdlibModuleNames(carried)).toEqual([...carried, ...handWritten].sort());
    // A hand-written name in the set changes nothing.
    expect(stdlibModuleNames([...carried, "std/signal"])).toEqual(
      [...carried, ...handWritten].sort(),
    );
  });

  test("a carried set naming no module is refused", () => {
    expect(() => stdlibModuleNames(["std/colour"])).toThrow('No Wren module "std/colour"');
  });

  test("a carried set serves only its modules", async () => {
    const modules = await loadStdlibModules(carried);
    expect(Object.keys(modules).sort()).toEqual([...carried, ...handWritten].sort());
    // The full library is still served whole.
    const full = await loadStdlibModules();
    expect(full["system/files"]).toContain("class Files");
    expect(full[APPS_MODULE]).toContain('import "system/scripting/apps" for Apps');
    // A set of hand-written modules only carries no generated one: it is
    // not the full library, whichever was asked for first.
    const none = await loadStdlibModules(["std/signal"]);
    expect(Object.keys(none).sort()).toEqual([...handWritten].sort());
    expect(await loadStdlibSource(["std/signal"])).not.toContain('import "std/color"');
  });

  test("a refused module's load error is the standalone message", () => {
    const said = standaloneErrors(carried, ["mine"]);
    expect(said("Could not load module 'system/files'.")).toBe(
      "system/files is not available in a standalone app",
    );
    expect(said("Could not load module 'apps'.")).toBe("apps is not available in a standalone app");
    // Wren's own words for a path nothing knows, and for what is carried.
    expect(said("Could not load module 'nowhere'.")).toBe("Could not load module 'nowhere'.");
    expect(said("Could not load module 'std/color'.")).toBe("Could not load module 'std/color'.");
    // An embedder's own module is the embedder's, whatever its name.
    expect(
      standaloneErrors(carried, ["system/files"])("Could not load module 'system/files'."),
    ).toBe("Could not load module 'system/files'.");
  });

  test("a carried set's bootstrap lists and loads only carried classes", async () => {
    const reduced = await loadStdlibSource(carried);
    expect(reduced).toContain(`static list { ${JSON.stringify(stdlibModuleNames(carried))} }`);
    expect(reduced).toContain('import "std/color"');
    expect(reduced).not.toContain('import "system/files"');
    expect(reduced).not.toContain('"FileEntry"');
    const full = await loadStdlibSource();
    expect(full).toContain('import "system/files"');
    expect(full).toContain(`static list { ${JSON.stringify(stdlibModuleNames())} }`);
  });

  test("the folder-action module states its own imports", async () => {
    const file = STDLIB_MODULE_FILES["wren/stdlib/folder-action"] ?? "";
    const text = await Bun.file(new URL(`../../${file}`, import.meta.url)).text();
    expect(text).toContain('import "system/scripting/bus" for Bus');
    // Served as written: nothing is added that a reader of the file cannot see.
    expect((await loadStdlibModules())["wren/stdlib/folder-action"]).toBe(text);
  });
});

describe.each(["main", "worker"] as const)("%s FolderAction", (thread) => {
  test("a watch hears its folder's bus events until it stops", async () => {
    const vm = await createVMForTest({ thread, stdlib: true });
    try {
      expect(
        await vm.interpret(`
import "wren/stdlib/folder-action" for FolderAction
var Watch = FolderAction.watch("/Home/Inbox", {"onAdd": Fn.new {|e| System.print(e["path"]) }})
`),
      ).toBe(0);
      busEmit("vfs.itemAdded", { path: "/Home/Elsewhere/b.txt" });
      busEmit("vfs.itemAdded", { path: "/Home/Inbox/a.txt" });
      // A worker VM's text and its newline arrive as two messages.
      await until(() => vm.output().endsWith("\n"), "the watch's handler");
      expect(vm.output()).toBe("/Home/Inbox/a.txt\n");
      expect(await vm.interpret("Watch.stop()")).toBe(0);
      busEmit("vfs.itemAdded", { path: "/Home/Inbox/c.txt" });
      expect(await vm.interpret('System.print("stopped")')).toBe(0);
      expect(vm.output()).toBe("/Home/Inbox/a.txt\nstopped\n");
      expect(vm.errors()).toEqual([]);
    } finally {
      await vm.dispose();
    }
  });
});
