import { describe, expect, test } from "bun:test";
import { createVM, type WrenDebugPause } from "../../sdk/wren/index.ts";
import { deferred, tick } from "../../sdk/wren/test-vm.ts";
import { createWrenErrorPrinter } from "../../sdk/wren/diagnostics.ts";
import { createScribeBlockErrors, runEditor, releaseVM, type ScribeRuntimeState } from "./store.ts";

function entry(source = "") {
  const output: string[] = [];
  const pauses: WrenDebugPause[] = [];
  const stopped = deferred<WrenDebugPause>();
  const state = {
    vm: null,
    vmBusy: false,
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
      setVmStatus: () => {},
      setPromptCont: () => {},
      setBreakpoints: () => {},
      setDebugState: () => {},
      showPause: (pause: WrenDebugPause | null) => {
        if (pause) {
          pauses.push(pause);
          stopped.resolve(pause);
        }
      },
    },
  } as unknown as ScribeRuntimeState;
  return { state, output, pauses, stopped };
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
    s.state.vm!.debugger!.resume("continue");
    await running;
    await tick();
    expect(s.output).toContain(`inside ${_kind}`);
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
    s.state.vm!.debugger!.resume("stepInto");
    await tick();
    expect(s.pauses.length).toBeGreaterThan(1);
    expect(s.pauses[1]!.line).toBe(4);
    s.state.vm!.debugger!.resume("continue");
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
        onError: (type, module, line, message) => hooks.onError({ type, module, line, message }),
      });
      try {
        expect(await vm.interpret("null.missing()")).toBe(2);
        expect(s.output[0]).toStartWith("main:1: Null does not implement");
        s.output.length = 0;
        expect(await vm.interpret(source)).toBe(0);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(s.output[0]).toBe(
          `main:3: Runtime error in ${label}: Null does not implement 'boom()'.`,
        );
        expect(s.output).toContain(`main:3: ${label}`);
      } finally {
        vm.dispose();
      }
    },
  );
});
