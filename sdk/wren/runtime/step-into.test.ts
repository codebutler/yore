// Step Into from design (F8 with no program running): the run starts
// stopped on the first line of the user's own code — the startup form's
// Load handler, or Main.run() — on the real worker VM with Wrench's prelude,
// boot and start sources. It used to run to the end: the start was a pause()
// requested between interprets, which the startup interpret's arm discards.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { WrenDebugPause, WrenDebugger } from "../types.ts";
import {
  STARTUP_MAIN,
  addModule,
  blankProject,
  parseProject,
  projectSource,
  setModuleCode,
  setProjectInfo,
  type ProjectDoc,
} from "./project-model.ts";
import { startTestRun as startRun } from "./test-run.ts";
import { wireByName } from "./test-wiring.ts";

/** The fixtures write their handlers as `button1_Click`; test-wiring.ts
 *  wires them, as the Events panel would. */
const startTestRun: typeof startRun = (p, ...rest) => startRun(wireByName(p), ...rest);

/** Starts `p` as Step Into from design does, taking `steps` resumes in turn
 *  (then Continue); returns each stop's function and source line text. */
async function stepFromDesign(p: ProjectDoc, steps: ("stepInto" | "stepOver")[]) {
  const lines = projectSource(p).source.split("\n");
  const stops: { reason: string; function: string; text: string }[] = [];
  const run = await startTestRun(p, {
    files: new Map(),
    stepInto: (pause: WrenDebugPause, debug: WrenDebugger) => {
      stops.push({
        reason: pause.reason,
        function: pause.frames[0]?.function ?? "",
        text: (lines[pause.line - 1] ?? "").trim(),
      });
      debug.resume(steps.shift() ?? "continue");
    },
  });
  return { run, stops };
}

describe("Step Into from design", () => {
  test("stops on the startup form's Load handler's first line (Address Book)", async () => {
    const p = parseProject(
      readFileSync(
        new URL("../../../test-fixtures/wrench/address-book.wrench", import.meta.url),
        "utf8",
      ),
    );
    const { run, stops } = await stepFromDesign(p, ["stepInto", "stepOver"]);
    try {
      expect(stops[0]).toEqual({
        reason: "step",
        function: "formLoad(_)",
        text: "Contacts.load()",
      });
      // Into Contacts.load(), then over its first statement.
      expect(stops[1]).toEqual({ reason: "step", function: "load()", text: "__all = []" });
      expect(stops[2]?.function).toBe("load()");
      expect(stops[2]?.text).toBe("if (Files.exists(path)) {");
      expect(stops).toHaveLength(3);
      expect(run.shown()).toEqual(["Book"]);
    } finally {
      await run.vm.dispose();
    }
  });

  test("stops on Main.run()'s first line", async () => {
    let p = blankProject();
    p = setModuleCode(
      addModule(p, "m_1").project,
      "m_1",
      `class Main {
  static run() {
    var greeting = "main"
    System.print(greeting)
    Windows.Window1.show()
  }
}
`,
    );
    p = setProjectInfo(p, { startup: STARTUP_MAIN });
    const { run, stops } = await stepFromDesign(p, ["stepOver"]);
    try {
      expect(stops).toEqual([
        { reason: "step", function: "run()", text: 'var greeting = "main"' },
        { reason: "step", function: "run()", text: "System.print(greeting)" },
      ]);
      expect(run.vm.output()).toBe("main\n");
    } finally {
      await run.vm.dispose();
    }
  });
});
