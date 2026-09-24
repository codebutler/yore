// Gates over every registered binding descriptor (plan §7): the descriptor
// lint, the droplet-compatibility golden set, the compile gate with its boot
// budget, and the readers (Help's member list, Scribe's completions) seeing
// the descriptors' members.

import { describe, expect, test } from "bun:test";
import { createVM } from "../index.ts";
import { loadStdlibSource } from "../stdlib.ts";
import { STDLIB_SERVICES } from "../stdlib/services.ts";
import { WRENCH_DESCRIPTORS } from "../../wrench-runtime/model/index.ts";
import { lineCount } from "../source-lines.ts";
import { buildCompletionScope } from "../../scripting/dictionary-model.ts";
import { bindHost, defineService, method, stub, t } from "./index.ts";
import { Clipboard } from "../stdlib/clipboard.ts";
import { emitWren } from "./emit-wren.ts";
import { lintDescriptor } from "./lint.ts";
import { bindingClass } from "./model.ts";
import { bindingSignatures } from "./signatures.ts";

/** Every descriptor that ships: the stdlib's, then Wrench's. */
const REGISTERED = [...STDLIB_SERVICES, ...WRENCH_DESCRIPTORS];

describe("descriptor lint", () => {
  for (const desc of REGISTERED) {
    test(desc.name, () => {
      expect(lintDescriptor(desc)).toEqual([]);
    });
  }

  test("catches what the policy forbids", () => {
    const bad = defineService("bad_Name", {
      description: "",
      methods: {
        Read: method({ class: t.string }, t.string, ""),
        write: method({ a: t.optional(t.string), b: t.string }, t.void, "Writes."),
        pick: method({ m: t.enum(["only"] as unknown as ["a", "b"]) }, t.void, "Picks."),
        blob: method({ a: t.bytes, b: t.bytes }, t.void, "Two blobs."),
        either: method({ x: t.oneOf(t.int, t.num) }, t.void, "Ambiguous."),
      },
    });
    const problems = lintDescriptor(bad).join("\n");
    for (const expected of [
      "class names are PascalCase",
      "bad_Name: needs a description",
      "bad_Name.Read: members are lowerCamel",
      "bad_Name.Read: needs a description",
      'parameter "class" must be a lowerCamel, non-reserved name',
      'required "b" follows an optional parameter',
      "an enum needs at least two options",
      "at most one t.bytes parameter",
      "t.oneOf alternatives must be different Wren classes",
    ])
      expect(problems).toContain(expected);
  });
});

describe("droplet compatibility", () => {
  // The canonical signatures the hand-written vfs.wren and clipboard.wren
  // declared before they were generated (parsed with js/wren/reference.ts at
  // 50e2d27ec). Users' Scribe droplets call these; the generated classes must
  // keep every one. Removing a line here is a breaking change to user
  // scripts and needs a migration story, not a test edit.
  const BEFORE: Record<string, readonly string[]> = {
    VFS: [
      "static read(_)",
      "static write(_,_)",
      "static readBlob(_)",
      "static writeBin(_,_)",
      "static list(_)",
      "static stat(_)",
      "static exists(_)",
      "static mkdir(_)",
      "static moveToTrash(_)",
    ],
    Clipboard: ["static read()", "static write(_)"],
    // dialog.wren at 599b2c29c: its title argument is now `options` (a
    // String is still the title), so every old call still binds.
    // font.wren at 765089071, before Font became a descriptor.
    Font: [
      "static new(_,_)",
      "static new(_,_,_,_,_)",
      "name",
      "size",
      "bold",
      "italic",
      "underline",
      "withName(_)",
      "withSize(_)",
      "withBold(_)",
      "withItalic(_)",
      "withUnderline(_)",
      "==(_)",
      "!=(_)",
      "toString",
    ],
    Dialog: [
      "static alert(_)",
      "static alert(_,_)",
      "static confirm(_)",
      "static prompt(_)",
      "static prompt(_,_)",
    ],
  };

  for (const [name, signatures] of Object.entries(BEFORE)) {
    test(`${name} keeps every signature droplets use`, () => {
      const desc = REGISTERED.find((d) => d.name === name)!;
      const now = new Set(bindingSignatures(desc).map((s) => s.signature));
      expect(signatures.filter((s) => !now.has(s))).toEqual([]);
    });
  }
});

describe("compile gate", () => {
  // Plan §9.8: 100 ms worker boot and 6 000 bootstrap lines, reviewed when
  // either is hit. The median of five boots keeps one slow runner tick from
  // failing the gate; the measurement is logged so a creep is visible.
  // Wall-clock is only asserted on a developer machine. CI's xs runner (2 vCPUs
  // under `bun test --parallel=4`) measured this boot at 153 ms and then 430 ms
  // for a ~35 ms local boot, so no fixed CI budget is honest; the line budget
  // above is the deterministic regression guard there, and the timings print.
  const BOOT_BUDGET_MS = 100;
  const ASSERT_BOOT_TIME = !process.env.CI;
  const LINE_BUDGET = 6000;

  test("the whole generated bootstrap compiles with zero errors", async () => {
    const errors: string[] = [];
    const vm = await createVM({
      stdlib: true,
      onError: (type, module, line, message) => errors.push(`${type} ${module}:${line} ${message}`),
    });
    expect(await vm.interpret("System.print([VFS, Clipboard, Refs_, Callbacks_])")).toBe(0);
    expect(errors).toEqual([]);
    vm.dispose();
  });

  test(`bootstrap within ${LINE_BUDGET} lines; worker boot within ${BOOT_BUDGET_MS} ms`, async () => {
    const source = await loadStdlibSource();
    expect(lineCount(source)).toBeLessThan(LINE_BUDGET);

    const started = performance.now();
    for (let i = 0; i < 100; i++) emitWren(REGISTERED);
    const emitMs = (performance.now() - started) / 100;

    const boot = async (thread: "main" | "worker") => {
      const times: number[] = [];
      // One warm-up: the first VM in the process pays wasm instantiation.
      (await createVM({ stdlib: true, thread })).dispose();
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        const vm = await createVM({ stdlib: true, thread });
        times.push(performance.now() - t0);
        vm.dispose();
      }
      return times.sort((a, b) => a - b)[2]!;
    };
    const main = await boot("main");
    const worker = await boot("worker");
    console.log(
      `[wren-bindings] bootstrap ${lineCount(source)} lines; emit ${emitMs.toFixed(3)} ms; ` +
        `boot median main ${main.toFixed(1)} ms, worker ${worker.toFixed(1)} ms`,
    );
    if (ASSERT_BOOT_TIME) {
      expect(worker).toBeLessThan(BOOT_BUDGET_MS);
      expect(main).toBeLessThan(BOOT_BUDGET_MS);
    }
  });
});

describe("readers", () => {
  test("Help's member list is the descriptor's, keyed by canonical signature", () => {
    const vfs = bindingClass(STDLIB_SERVICES[0]);
    expect(vfs.name).toBe("VFS");
    expect(vfs.members[0]).toEqual({
      signature: "static read(_)",
      display: "read(path)",
      kind: "method",
      isStatic: true,
    });
  });

  test("Scribe's completions carry the descriptors' descriptions", async () => {
    const scope = buildCompletionScope({}, await loadStdlibSource());
    const vfs = scope.symbols.find((s) => s.name === "VFS")!;
    expect(vfs.info).toContain("desktop's filesystem");
    const read = vfs.members.find((m) => m.name === "read")!;
    expect(read.detail).toBe("read(path: path) → string");
    expect(read.info).toBe("The text of the file at path.");
  });

  test("a stub overrides only the members it names", async () => {
    const out: string[] = [];
    const vm = await createVM({
      stdlib: true,
      write: (text) => out.push(text),
      methods: bindHost([stub(Clipboard, { read: () => "stubbed" })]).methods,
    });
    await vm.interpret("System.print(Clipboard.read())\nSystem.print(VFS is Class)");
    expect(out.join("")).toBe("stubbed\ntrue\n");
    vm.dispose();
  });
});
