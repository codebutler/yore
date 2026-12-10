import type { WrenCallback } from "./index.ts";
import type { AnyDesc } from "./define.ts";
// Gates over every registered binding descriptor (plan §7): the descriptor
// lint, the compile gate with its boot budget (the bootstrap, and a program
// that imports every generated module), and Help's member list seeing the
// descriptors' members.

import { describe, expect, test } from "bun:test";
import { createVM } from "../index.ts";
import { loadStdlibModules, loadStdlibSource } from "../stdlib.ts";
import { GENERATED_MODULES } from "../generated/index.ts";
import { Files } from "../generated/system/files/Files.ts";
import { Clipboard } from "../generated/system/clipboard/Clipboard.ts";
import { lineCount } from "../source-lines.ts";
import { bindHost, defineService, instanceOf, method, stub, t } from "./index.ts";
import { emitWrenModule } from "./emit-wren.ts";
import { lintDescriptor } from "./lint.ts";
import { bindingClass } from "./model.ts";

const GENERATED = GENERATED_MODULES.flatMap<AnyDesc>((m) => m.descriptors);
/** Every descriptor that ships: the generated ones, then Wrench's. */
const REGISTERED = [...GENERATED];

/** A program that imports every class of every generated module. */
const IMPORT_ALL = GENERATED_MODULES.map(
  (m) =>
    `import "${m.path}" for ${m.descriptors.flatMap((d) => (d.kind === "topic" ? [] : [d.name])).join(", ")}`,
).join("\n");

describe("descriptor lint", () => {
  for (const desc of REGISTERED) {
    test(desc.kind === "topic" ? desc.topic : desc.name, () => {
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

describe("compile gate", () => {
  // Plan §9.8: 100 ms worker boot and 6 000 module lines, reviewed when
  // either is hit. Importing every module is measured but not held to the
  // boot budget: programs load only the modules they use. The median of five
  // boots keeps one slow runner tick from failing the gate; the measurement
  // is logged so a creep is visible.
  // Wall-clock is only asserted on a developer machine. CI's xs runner (2 vCPUs
  // under `bun test --parallel=4`) measured this boot at 153 ms and then 430 ms
  // for a ~35 ms local boot, so no fixed CI budget is honest; the line budget
  // test is the deterministic regression guard there, and the timings print.
  //
  // The line budget was one number for "the bootstrap plus every module",
  // which G1 outgrew by adding the toolkit (6291 lines; a worker importing
  // everything still booted in 80 ms at load average 76). A program pays the
  // bootstrap always and a module only when it imports it, so the budget is
  // now per part: the bootstrap, and any one module. A module past it is
  // split, not the budget raised: gui/toolkit reached 6034 lines in G1.6
  // (an import cost a worker +45-80 ms median at load ~7), and the Toolbox's
  // Bars, Status and Lists groups became modules of their own. The budget was
  // then raised from 6000 to 7500 lines: giving every widget setter a reader
  // (sdk/gui/setter-readers.test.ts) took gui/toolkit from 5946 to about
  // 7230 lines, nearly all of it Widget's readers and the properties they
  // pair into, which belong to the one class every widget inherits.
  const BOOT_BUDGET_MS = 100;
  const ASSERT_BOOT_TIME = !process.env.CI;
  const BOOTSTRAP_LINE_BUDGET = 1500;
  const MODULE_LINE_BUDGET = 7500;

  test("the bootstrap and every generated module compile with zero errors", async () => {
    const errors: string[] = [];
    const vm = await createVM({
      stdlib: true,
      onError: (type, module, line, message) =>
        errors.push(`${String(type)} ${module}:${String(line)} ${message}`),
    });
    expect(
      await vm.interpret(`${IMPORT_ALL}\nSystem.print([Files, Clipboard, Refs_, Callbacks_])`),
    ).toBe(0);
    expect(errors).toEqual([]);
    await vm.dispose();
  });

  // A module imports only the modules it names classes from (a superclass, a
  // VM member's library class); everything else loads on its first use. So
  // each one is a program's first import on its own: gui/widget-kernel's
  // former import of gui/toolkit ran toolkit before WidgetNode existed.
  test("every generated module imports first, on its own", async () => {
    const failed: string[] = [];
    for (const m of GENERATED_MODULES) {
      const errors: string[] = [];
      const vm = await createVM({
        stdlib: true,
        onError: (type, module, line, message) =>
          errors.push(`${module}:${String(line)} ${message}`),
      });
      if ((await vm.interpret(`import "${m.path}"`)) !== 0)
        failed.push(`${m.path}: ${errors.join("; ")}`);
      await vm.dispose();
    }
    expect(failed).toEqual([]);
  });

  test("no module imports one it names nothing from", async () => {
    const modules = await loadStdlibModules();
    const bare = Object.entries(modules).flatMap(([name, source]) =>
      [...source.matchAll(/^import ("[^"]+")$/gm)].map(
        (line) => `${name}: import ${String(line[1])}`,
      ),
    );
    expect(bare).toEqual([]);
  });

  test(`bootstrap within ${String(BOOTSTRAP_LINE_BUDGET)} lines, each module within ${String(MODULE_LINE_BUDGET)}`, async () => {
    const source = await loadStdlibSource();
    const modules = await loadStdlibModules();
    const moduleLines = Object.values(modules).reduce((n, m) => n + lineCount(m), 0);
    const largestEntry = Object.entries(modules)
      .map(([name, m]) => [name, lineCount(m)] as const)
      .sort((a, b) => b[1] - a[1])[0];
    if (!largestEntry) throw new Error("expected stdlib modules");
    const [largest, largestLines] = largestEntry;
    console.log(
      `[wren-bindings] bootstrap ${String(lineCount(source))} lines + ${String(moduleLines)} in ${String(Object.keys(modules).length)} modules (largest ${largest}: ${String(largestLines)})`,
    );
    expect(lineCount(source)).toBeLessThan(BOOTSTRAP_LINE_BUDGET);
    expect(largestLines).toBeLessThan(MODULE_LINE_BUDGET);
  });

  // Eighteen VM boots (a warm-up and five samples of three kinds, twelve of
  // them in workers) take ~1 s here but went past bun's 5 s default on CI,
  // whose runner shares its CPUs with the e2e emulators (#1098). Where
  // nothing is asserted there is nothing for a median or a warm-up to
  // protect: CI boots one worker VM, cold, that imports every generated
  // module (the main thread's is the test above), and logs it. Six boots
  // took 7.2 s with eight busy loops beside a 2-CPU replica; one takes ~3 s.
  const SAMPLES = ASSERT_BOOT_TIME ? 5 : 1;
  test(`worker boot within ${String(BOOT_BUDGET_MS)} ms`, async () => {
    const emitRuns = ASSERT_BOOT_TIME ? 100 : 10;
    const started = performance.now();
    for (let i = 0; i < emitRuns; i++)
      for (const m of GENERATED_MODULES) emitWrenModule(m.descriptors, m.path);
    const emitMs = (performance.now() - started) / emitRuns;

    /** Median of the samples: a VM, and (`all`) a first interpret that
     *  imports every generated module. Each sample starts once the last
     *  one's worker has exited: Bun tears a terminated worker down on its
     *  own thread, and a boot beside that teardown measured 148–190 ms
     *  against 66–72 ms after it (2026-09-30). A page boots a program's
     *  worker long after the last run's is gone. */
    const boot = async (thread: "main" | "worker", all: boolean) => {
      const times: number[] = [];
      // One warm-up: the first VM in the process pays wasm instantiation.
      if (ASSERT_BOOT_TIME) await (await createVM({ stdlib: true, thread })).dispose();
      for (let i = 0; i < SAMPLES; i++) {
        const t0 = performance.now();
        const vm = await createVM({ stdlib: true, thread });
        if (all) expect(await vm.interpret(IMPORT_ALL)).toBe(0);
        times.push(performance.now() - t0);
        await vm.dispose();
      }
      return times.sort((a, b) => a - b)[Math.floor(SAMPLES / 2)];
    };
    const workerAll = await boot("worker", true);
    if (!ASSERT_BOOT_TIME) {
      console.log(
        `[wren-bindings] emit ${emitMs.toFixed(3)} ms; one cold worker boot importing every module ${workerAll.toFixed(1)} ms`,
      );
      return;
    }
    const main = await boot("main", false);
    const worker = await boot("worker", false);
    console.log(
      `[wren-bindings] emit ${emitMs.toFixed(3)} ms; boot median ` +
        `main ${main.toFixed(1)} ms, worker ${worker.toFixed(1)} ms, ` +
        `worker importing every module ${workerAll.toFixed(1)} ms`,
    );
    expect(worker).toBeLessThan(BOOT_BUDGET_MS);
    expect(main).toBeLessThan(BOOT_BUDGET_MS);
  }, 15_000);
});

describe("readers", () => {
  test("Help's member list is the descriptor's, keyed by canonical signature", () => {
    const vfs = bindingClass(Files);
    expect(vfs.name).toBe("Files");
    expect(vfs.members.find((m) => m.signature === "static readText(_)")).toEqual({
      signature: "static readText(_)",
      display: "readText(path)",
      kind: "method",
      isStatic: true,
    });
  });

  test("a call that takes a string list answers early with blocks that come due while it waits", async () => {
    // A List(of String) argument rides Host.callBin; it once answered only
    // when the call did, so a watch block fired during Files.readTexts ran
    // after it (Tasks' reload read a folder another program changed).
    const { FileWatch } = await import("../generated/system/files/FileWatch.ts");
    const { createTestVM, tick } = await import("../test-vm.ts");
    let watcher: ((a: { change: { path: string } }) => void) | null = null;
    const vm = await createTestVM({
      stdlib: true,
      hosts: {
        bindings: [
          stub(Files, {
            watch: ({ fn }) => {
              watcher = fn as typeof watcher;
              return instanceOf(FileWatch, {
                props: { active: { get: () => true } },
                methods: { cancel: () => {} },
              });
            },
            readTexts: async ({ paths }) => {
              await new Promise((r) => setTimeout(r, 1));
              watcher?.({ change: { path: "/Home/a" } });
              await new Promise((r) => setTimeout(r, 5));
              return paths.map((p) => `text of ${p}`);
            },
          }),
        ],
      },
    });
    await vm.interpret(
      'import "system/files" for Files\nFiles.watch("/Home") {|c| System.print("changed %(c.path)") }\nSystem.print(Files.readTexts(["/Home/a", "/Home/b"]))',
    );
    await tick();
    expect(vm.errors()).toEqual([]);
    expect(vm.output().trim().split("\n")).toEqual([
      "changed /Home/a",
      "[text of /Home/a, text of /Home/b]",
    ]);
  });

  test("blocks a host call fires before and while it waits run in the order fired", async () => {
    // YoreNet.ensureOnline fires "connecting" synchronously, before its call
    // parks, and "online" later: the first used to queue behind the whole
    // script and run after the second.
    const { YoreNet } = await import("../generated/system/yorenet/YoreNet.ts");
    const { createTestVM, tick } = await import("../test-vm.ts");
    type NetworkState = "offline" | "connecting" | "online";
    let state: NetworkState = "offline";
    const watchers: WrenCallback<{ e: { value: NetworkState; previous?: NetworkState | null } }>[] =
      [];
    const set = (next: NetworkState) => {
      const previous = state;
      state = next;
      for (const fire of watchers) fire({ e: { value: next, previous } });
    };
    const vm = await createTestVM({
      stdlib: true,
      hosts: {
        bindings: [
          stub(YoreNet, {
            props: {
              networkState: { get: () => state },
              peerStats: {
                get: () => ({
                  peerCount: 0,
                  roomCount: 0,
                  txBytes: 0,
                  rxBytes: 0,
                  txMsgs: 0,
                  rxMsgs: 0,
                }),
              },
            },
            onNetworkStateChange: ({ fn }) => void watchers.push(fn),
            ensureOnline: async () => {
              set("connecting");
              await new Promise((r) => setTimeout(r, 5));
              set("online");
            },
          }),
        ],
      },
    });
    await vm.interpret(
      'import "system/yorenet" for YoreNet\nYoreNet.onNetworkStateChange {|e| System.print(e.value) }\nYoreNet.ensureOnline()\nSystem.print("done")',
    );
    await tick();
    expect(vm.output().trim().split("\n")).toEqual(["connecting", "online", "done"]);
    await vm.dispose();
  });

  test("a stub overrides only the members it names", async () => {
    const out: string[] = [];
    const vm = await createVM({
      stdlib: true,
      write: (text) => out.push(text),
      methods: bindHost([stub(Clipboard, { read: () => "stubbed" })]).methods,
    });
    await vm.interpret(
      'import "system/clipboard" for Clipboard\nimport "system/files" for Files\nSystem.print(Clipboard.read())\nSystem.print(Files is Class)',
    );
    expect(out.join("")).toBe("stubbed\ntrue\n");
    await vm.dispose();
  });
});

test("an optional event sample that is null stays null (RichTextEditor's EmbedClick)", async () => {
  // A click in a rich-text page on no embed sends a null sample; naming its
  // source must not turn it into a half-made value that fails validation.
  const { GENERATED_BINDINGS } = await import("../generated/host.ts");
  const { wrapWidget } = await import("../generated/gui/toolkit/host.ts");
  const { RichTextEditor } = await import("../../gui/internal/widgets/rich-text-editor.ts");
  const bindings = bindHost(GENERATED_BINDINGS);
  const page = new RichTextEditor();
  expect(() =>
    bindings.deliverEvent(wrapWidget.wrap(page), "EmbedClick", { e: null }),
  ).not.toThrow();
  bindings.dispose();
});
