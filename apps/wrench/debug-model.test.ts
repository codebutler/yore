import { fixturePromise } from "../../sdk/std/testing/promise.ts";
import { describe, expect, test } from "bun:test";
import {
  GLOBALS_NODE,
  programClassName,
  createBreakpointStore,
  firstUserFrame,
  frameKey,
  globalKey,
  localsNodes,
  refOfKey,
  stackRows,
  endTarget,
  handleTestStop,
  refuseDebugSession,
  stopWhere,
} from "./debug-model.ts";
import type { RunPause } from "../../sdk/wren/runtime/runtime.ts";

describe("breakpoints", () => {
  test("toggle, move with an edit, drop", () => {
    const bp = createBreakpointStore();
    bp.toggle("f1", 5);
    bp.toggle("f1", 3);
    bp.toggle("m1", 2);
    expect(bp.of("f1")).toEqual([3, 5]);
    bp.toggle("f1", 5);
    expect(bp.of("f1")).toEqual([3]);
    bp.set("f1", [4, 4, 9]);
    expect(bp.of("f1")).toEqual([4, 9]);
    bp.drop("f1");
    expect([...bp.lines.get().keys()]).toEqual(["m1"]);
    bp.clear();
    expect(bp.lines.get().size).toBe(0);
  });

  test("an unchanged set does not notify", () => {
    const bp = createBreakpointStore();
    bp.set("f1", [2]);
    const before = bp.lines.get();
    bp.set("f1", [2]);
    expect(bp.lines.get()).toBe(before);
  });
});

const PAUSE: RunPause = {
  reason: "breakpoint",
  unit: "f1",
  line: 7,
  frames: [
    { index: 0, function: "show(_)", unit: null, line: 90, library: true, variables: [] },
    { index: 1, function: "call()", unit: null, line: 91, library: true, variables: [] },
    {
      index: 2,
      function: "Button1_Click()",
      unit: "f1",
      line: 7,
      library: false,
      variables: [
        { name: "this", type: "Form1__Run_", value: "instance of Form1__Run_", children: 2 },
        { name: "n", type: "Num", value: "3", children: 0 },
      ],
    },
    { index: 3, function: "(script)", unit: "m1", line: 2, library: false, variables: [] },
  ],
  globals: [
    { name: "Form1__Swap1", type: "Class", value: "Form1__Swap1", children: 0 },
    { name: "Contacts", type: "Class", value: "Contacts", children: 0 },
    { name: "Form1__Swap2", type: "Class", value: "Form1__Swap2", children: 0 },
  ],
};

const names: Record<string, string> = { f1: "Form1", m1: "Contacts" };

test("the call stack collapses library frames and names each frame", () => {
  expect(stackRows(PAUSE, (u) => names[u])).toEqual([
    { id: "lib0", label: "[Library code]", frame: null },
    { id: "f2", label: "Form1.Button1_Click, line 7", frame: 2 },
    { id: "f3", label: "Contacts (top level), line 2", frame: 3 },
  ]);
  expect(firstUserFrame(PAUSE)).toBe(2);
});

test("under Debug Test, a stop in the program ends with the waiting test, a row that selects nothing", () => {
  const rows = stackRows({ ...PAUSE, waiting: "ScoreTest: A › one" }, (u) => names[u]);
  expect(rows.at(-1)).toEqual({
    id: "waiting",
    label: "ScoreTest: A › one (waiting on the program)",
    frame: null,
  });
  expect(rows.length).toBe(4);
});

test("a frame in an imported project is a row of its own, but not where a stop shows", () => {
  const imported = {
    path: "/Home/Lib/Contacts.wrench",
    title: "Contacts",
    moduleId: "m_c",
    module: "Store",
  };
  const pause: RunPause = {
    ...PAUSE,
    frames: [
      { index: 0, function: "abort(_)", unit: null, line: 1, library: true, variables: [] },
      { index: 1, function: "all", unit: null, line: 12, library: true, imported, variables: [] },
      ...PAUSE.frames.slice(2),
    ],
  };
  expect(stackRows(pause, (u) => names[u]).slice(0, 3)).toEqual([
    { id: "lib0", label: "[Library code]", frame: null },
    { id: "f1", label: "Contacts › Store.all, line 12", frame: 1 },
    { id: "f2", label: "Form1.Button1_Click, line 7", frame: 2 },
  ]);
  expect(firstUserFrame(pause)).toBe(2);
});

test("locals: the frame's variables, expandable, then Globals", () => {
  const collapsed = localsNodes(PAUSE, 2, new Map());
  expect(collapsed.map((n) => n.label)).toEqual([
    "this as Form1 = instance of Form1",
    "n as Num = 3",
    "Globals",
  ]);
  expect(collapsed[0].children?.map((c) => c.label)).toEqual(["…"]);
  expect(collapsed[1].children).toBeUndefined();
  expect(collapsed[2].id).toBe(GLOBALS_NODE);
  // Swap classes are the debugger's temporaries, and the remaining global
  // keeps the index the VM handed it.
  expect(collapsed[2].children?.map((c) => [c.id, c.label])).toEqual([
    [globalKey(1), "Contacts = Contacts"],
  ]);

  const loaded = new Map([
    [
      frameKey(2, 0),
      [
        { name: "_count", type: "Num", value: "1", children: 0 },
        { name: "_items", type: "List", value: "[1]", children: 1 },
      ],
    ],
  ]);
  const open = localsNodes(PAUSE, 2, loaded);
  expect(open[0].children?.map((c) => [c.id, c.label])).toEqual([
    ["f2.0/0", "_count as Num = 1"],
    ["f2.0/1", "_items as List = [1]"],
  ]);
});

test("node ids name the value to expand", () => {
  expect(refOfKey("f2.0/1/0")).toEqual({
    root: { kind: "frame", frame: 2, index: 0 },
    path: [1, 0],
  });
  expect(refOfKey(globalKey(3))).toEqual({ root: { kind: "global", index: 3 }, path: [] });
  expect(refOfKey(GLOBALS_NODE)).toBeNull();
  expect(refOfKey("f2.0/…")).toBeNull();
});

test("a runtime class reads as the program's", () => {
  expect(programClassName("Form1__Run_")).toBe("Form1");
  expect(programClassName("Form1__Window_")).toBe("Form1");
  expect(programClassName("Detail__Swap3")).toBe("Detail");
  expect(programClassName("Contact")).toBe("Contact");
});

describe("Debug Test stops", () => {
  const FAIL: RunPause = {
    reason: "error",
    message: "expect(received).toEqual(expected)\n\nExpected: 801\nReceived: 800",
    unit: "t1",
    line: 9,
    frames: [
      { index: 0, function: "toEqual(_)", unit: null, line: 40, library: true, variables: [] },
      {
        index: 1,
        function: "test(_,_) block argument",
        unit: "t1",
        line: 9,
        library: false,
        variables: [],
      },
    ],
    globals: [],
  };
  const testNames: Record<string, string> = { t1: "Test1" };
  function actions(choice: "end" | "debug" | "continue", current = true) {
    const log: string[] = [];
    return {
      log,
      act: {
        ask: (message: string, where: string) => {
          return fixturePromise(() => {
            log.push(`ask:${String(message.split("\n").at(-1))}|${where}`);
            return choice;
          });
        },
        enterBreak: (p: RunPause) => log.push(`break:${String(p.line)}`),
        resume: () => log.push("resume"),
        end: () => log.push("end"),
        current: () => current,
      },
    };
  }

  test("a breakpoint enters break mode without asking", async () => {
    const { log, act } = actions("end");
    await handleTestStop({ ...FAIL, reason: "breakpoint" }, (u) => testNames[u], act);
    expect(log).toEqual(["break:9"]);
  });

  test("a failing Expect asks the Run-time error sheet with its message first", async () => {
    const where = "In Test1.test(_,_) block argument at line 9 of Test1.";
    expect(stopWhere(FAIL, (u) => testNames[u])).toBe(where);
    for (const [choice, then] of [
      ["debug", "break:9"],
      ["continue", "resume"],
      ["end", "end"],
    ] as const) {
      const { log, act } = actions(choice);
      await handleTestStop(FAIL, (u) => testNames[u], act);
      expect(log).toEqual([`ask:Received: 800|${where}`, then]);
    }
  });

  test("a sheet answered after the run ended does nothing", async () => {
    const { log, act } = actions("debug", false);
    await handleTestStop(FAIL, (u) => testNames[u], act);
    expect(log).toHaveLength(1);
  });
});

describe("one debug session per window", () => {
  test("Debug Test is refused while the program runs, with a line saying why", () => {
    expect(refuseDebugSession("debug-test", { run: true, debugTest: false })).toContain(
      "while the program runs",
    );
    expect(refuseDebugSession("debug-test", { run: false, debugTest: false })).toBeNull();
  });

  test("Start (and Step Into) is refused while a test is being debugged", () => {
    expect(refuseDebugSession("run", { run: false, debugTest: true })).toContain(
      "while a test is being debugged",
    );
    expect(refuseDebugSession("run", { run: false, debugTest: false })).toBeNull();
  });

  test("End ends a Debug Test before anything else, else the program", () => {
    expect(endTarget({ run: false, debugTest: true })).toBe("debug-test");
    expect(endTarget({ run: true, debugTest: false })).toBe("run");
    expect(endTarget({ run: false, debugTest: false })).toBeNull();
  });
});
