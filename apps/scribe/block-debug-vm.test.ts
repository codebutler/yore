import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createVM, type WrenDebugPause } from "../../sdk/wren/index.ts";
import { deferred, tick, until } from "../../sdk/wren/test-vm.ts";
import { createWrenErrorPrinter } from "../../sdk/wren/diagnostics.ts";
import {
  createScribeBlockErrors,
  debugResume,
  runEditor,
  releaseVM,
  stopVM,
  type ScribeRuntimeState,
} from "./store.ts";
import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";

// App state reads need storage; a test realm binds none of its own.
let releaseStorage = () => {};
beforeAll(() => {
  releaseStorage = bindTestStorage(new Map());
});
afterAll(() => {
  releaseStorage();
});

function entry(source = "") {
  const output: string[] = [];
  const statuses: string[] = [];
  const pauses: WrenDebugPause[] = [];
  const stopped = deferred<WrenDebugPause>();
  const stepped = deferred<WrenDebugPause>();
  const state = {
    vm: null,
    vmBusy: false,
    foregroundBusy: false,
    blockDebugBusy: false,
    vmEpoch: 0,
    replBuffer: "",
    replCounter: 0,
    runErrors: null,
    breakpoints: [] as number[],
    debugState: "idle",
    diagnostics: { beginRun: () => 0, finishRun: () => {}, dispose: () => {} },
    errorPrinter: createWrenErrorPrinter(),
    view: {
      getEditorValue: () => source,
      appendOutput: (text: string) => void output.push(text),
      setVmBusy: () => {},
      setVmStatus: (label: string) => void statuses.push(label),
      setPromptCont: () => {},
      setBreakpoints: () => {},
      setDebugState: () => {},
      showPause: (pause: WrenDebugPause | null) => {
        if (pause) {
          pauses.push(pause);
          stopped.resolve(pause);
          if (pauses.length === 2) stepped.resolve(pause);
        }
      },
    },
  } as unknown as ScribeRuntimeState;
  return { state, output, statuses, pauses, stopped, stepped };
}

const BUS = `import "system/scripting/bus" for Bus
Bus.on("script.scribe-debug") {|payload|
  System.print("inside bus")
  System.print("after bus")
}
Bus.emit("script.scribe-debug", 1)
`;

const TIMER = `import "std/timers" for Timers
Timers.after(10) {
  System.print("inside timer")
}
`;

test.each([
  ["bus", BUS, 3],
  ["timer", TIMER, 3],
] as const)("Scribe stops at a breakpoint in a %s block", async (_kind, source, line) => {
  const s = entry(source);
  s.state.breakpoints = [line];
  try {
    const running = runEditor(s.state);
    const pause = await s.stopped.promise;
    expect(pause.reason).toBe("breakpoint");
    expect(pause.line).toBe(line);
    expect(s.output).not.toContain(`inside ${_kind}`);
    debugResume(s.state, "continue");
    await running;
    for (let i = 0; i < 100 && !s.output.includes(`inside ${_kind}`); i++) await tick();
    expect(s.output).toContain(`inside ${_kind}`);
    for (let i = 0; i < 100 && s.state.debugState !== "idle"; i++) await tick();
    expect(s.state.debugState).toBe("idle");
    expect(s.state.vmBusy).toBe(false);
    expect(s.statuses.at(-1)).toBe("VM ready");
  } finally {
    releaseVM(s.state);
  }
});

test("Stop ends a timer block paused after Run returned", async () => {
  const s = entry(TIMER);
  s.state.breakpoints = [3];
  try {
    await runEditor(s.state);
    await s.stopped.promise;
    expect(s.state.debugState).toBe("paused");
    expect(s.state.vmBusy).toBe(true);
    stopVM(s.state);
    expect(s.state.vm).toBeNull();
    expect(s.state.debugState).toBe("idle");
    expect(s.statuses.at(-1)).toBe("VM stopped");
  } finally {
    releaseVM(s.state);
  }
});

test("Scribe Run reports a timer failure without unwinding a try around Time.sleep", async () => {
  const s = entry(`import "std/timers" for Timers
import "std/time" for Time
Timers.after(5) { null.boom() }
var waiting = Fiber.new {
  Time.sleep(60)
  System.print("after sleep")
  return null
}
System.print("try: %(waiting.try())")
`);
  try {
    await runEditor(s.state);
    expect(s.output).toContain(
      "main:3: Runtime error in after(_,_) block argument: Null does not implement 'boom()'.",
    );
    expect(s.output.join("")).toContain("after sleep");
    expect(s.output.join("")).toContain("try: null");
    expect(s.statuses.at(-1)).toBe("Run finished with errors");
  } finally {
    releaseVM(s.state);
  }
});

test("a timer due while the worker computes runs at the script's next wait", async () => {
  // The timer comes due while the script is still computing before its
  // sleep (a slow worker on a loaded runner): it runs inside the sleep, not
  // after the whole run.
  const s = entry(`import "std/timers" for Timers
import "std/time" for Time
Timers.after(5) { null.boom() }
var spin = System.clock + 0.05
while (System.clock < spin) {}
var waiting = Fiber.new {
  Time.sleep(60)
  System.print("after sleep")
  return null
}
System.print("try: %(waiting.try())")
`);
  try {
    await runEditor(s.state);
    expect(s.output).toContain(
      "main:3: Runtime error in after(_,_) block argument: Null does not implement 'boom()'.",
    );
    expect(s.output.join("")).toContain("after sleep");
    expect(s.output.join("")).toContain("try: null");
    expect(s.statuses.at(-1)).toBe("Run finished with errors");
  } finally {
    releaseVM(s.state);
  }
});

test("ticks that pile up while the worker computes still coalesce at its next wait", async () => {
  // Timers.every coalesces: the ~60 ticks due while the script computes for
  // 300 ms run once at its next wait (Time.sleep(0)), not once each. A loaded
  // runner adds a few runs of ticks due during the wait itself; uncoalesced,
  // the pile alone ran about 55 times.
  const s = entry(`import "std/timers" for Timers
import "std/time" for Time
var n = 0
var t = Timers.every(5) { n = n + 1 }
var spin = System.clock + 0.3
while (System.clock < spin) {}
Time.sleep(0)
var seen = n
t.cancel()
System.print("ticks %(seen)")
`);
  try {
    await runEditor(s.state);
    const ticks = Number(/ticks (\d+)/.exec(s.output.join(""))?.[1]);
    expect(ticks).toBeGreaterThanOrEqual(1);
    expect(ticks).toBeLessThan(20);
  } finally {
    releaseVM(s.state);
  }
});

test("Scribe steps into a host-called bus block", async () => {
  const s = entry(BUS);
  s.state.breakpoints = [3];
  try {
    const running = runEditor(s.state);
    const pause = await s.stopped.promise;
    expect(pause.line).toBe(3);
    debugResume(s.state, "stepInto");
    expect((await s.stepped.promise).line).toBe(4);
    debugResume(s.state, "continue");
    await running;
    await tick();
  } finally {
    releaseVM(s.state);
  }
});

describe.each(["main", "worker"] as const)("%s Scribe block errors", (thread) => {
  test.each([
    [
      "bus",
      `import "system/scripting/bus" for Bus
Bus.on("script.scribe-error") {|payload|
  null.boom()
}
Bus.emit("script.scribe-error", 1)
`,
      "on(_,_) block argument",
    ],
    [
      "timer",
      `import "std/timers" for Timers
Timers.after(5) {
  null.boom()
}
// Let the timer fire while the worker computes, with no later host call
// to dispatch the block before this interpret ends.
var spin = System.clock + 0.05
while (System.clock < spin) {}
`,
      "after(_,_) block argument",
    ],
  ] as const)(
    "attributes a failing %s block without changing ordinary run errors",
    async (_kind, source, label) => {
      const s = entry();
      const hooks = createScribeBlockErrors(s.state, s.state.vmEpoch);
      const vm = await createVM({
        thread,
        stdlib: true,
        hosts: { bindings: [], onBindings: hooks.onBindings, onBlockSettled: hooks.onBlockSettled },
        ...(thread === "worker" ? { debug: { blocks: {}, onPause: () => {} } } : {}),
        onError: (type, module, line, message) => {
          hooks.onError({ type, module, line, message });
        },
      });
      try {
        expect(await vm.interpret("null.missing()")).toBe(2);
        expect(s.output[0]).toStartWith("main:1: Null does not implement");
        s.output.length = 0;
        expect(await vm.interpret(source)).toBe(0);
        await until(() => s.output.includes(`main:3: ${label}`), "the block error trace arrives");
        expect(s.output[0]).toBe(
          `main:3: Runtime error in ${label}: Null does not implement 'boom()'.`,
        );
        expect(s.output).toContain(`main:3: ${label}`);
      } finally {
        await vm.dispose();
      }
    },
  );

  test("attributes a timer failure while the Run waits in Time.sleep", async () => {
    const s = entry();
    const hooks = createScribeBlockErrors(s.state, s.state.vmEpoch);
    const vm = await createVM({
      thread,
      stdlib: true,
      hosts: { bindings: [], onBindings: hooks.onBindings, onBlockSettled: hooks.onBlockSettled },
      ...(thread === "worker" ? { debug: { blocks: {}, onPause: () => {} } } : {}),
      onError: (type, module, line, message) => {
        hooks.onError({ type, module, line, message });
      },
    });
    try {
      expect(
        await vm.interpret(`import "std/timers" for Timers
import "std/time" for Time
Timers.after(5) { null.boom() }
Time.sleep(60)
`),
      ).toBe(0);
      // The timer's reporting fiber keeps the waiting Run alive. Its trace
      // still reaches Scribe's block error printer.
      hooks.flush();
      expect(s.output[0]).toContain("Runtime error in after(_,_) block argument");
    } finally {
      await vm.dispose();
    }
  });
});
