// Every sample under samples/ is a committed project AND an acceptance
// fixture: it must parse, its generated prelude and form text must compile on
// the real Wren VM, and its handlers must do what the sample promises. The
// host here is an in-memory stand-in for runtime.ts's bridge (same prelude,
// same coercion), so what is asserted is the Wren the user would run.

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { parseProject, type ProjectDoc } from "./project-model.ts";
import { startTestRun, type TestRunOptions } from "./test-run.ts";
import type { FormDoc } from "./form-model.ts";

const DIR = new URL("./samples/", import.meta.url);

function loadProject(file: string): ProjectDoc {
  return parseProject(readFileSync(new URL(file, DIR), "utf8"));
}

/** A one-form sample's form (the F4/F5 samples are version-2 files: they
 *  also prove an old file still opens). */
function load(file: string): FormDoc {
  return loadProject(file).forms[0]!.doc;
}

/** Boot a sample the way runtime.ts does, over an in-memory host. */
function run(doc: FormDoc | ProjectDoc, answers: TestRunOptions = {}) {
  const project: ProjectDoc =
    "forms" in doc ? doc : { ...parseProject(""), forms: [{ id: "f_1", doc }] };
  return startTestRun(project, answers);
}

test("every sample parses, and its prelude and code compile", async () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".wrench"));
  expect(files.sort()).toEqual([
    "countdown.wrench",
    "hello.wrench",
    "reaction-test.wrench",
    "stopwatch.wrench",
    "tip-calculator.wrench",
  ]);
  // The gallery lists exactly the committed samples.
  const { SAMPLES } = await import("./sample-catalog.ts");
  expect(SAMPLES.map((s) => s.file).sort()).toEqual(files.sort());
  for (const file of files) {
    const doc = load(file);
    const sample = await run(doc);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  }
});

describe("Hello", () => {
  test("Label + TextBox + Button; a click greets in the label and a MsgBox", async () => {
    const doc = load("hello.wrench");
    expect(doc.controls.map((c) => c.type)).toEqual(["label", "textbox", "button"]);
    const sample = await run(doc);
    sample.type("NameText", "text", "Ada");
    await sample.fire("HelloButton", "Click");
    expect(sample.get("Greeting", "caption")).toBe("Hello, Ada!");
    expect(sample.messages).toEqual(["Hello, Ada!"]);
    sample.vm.dispose();
  });
});

describe("Tip Calculator", () => {
  test("the total follows the bill and tip, on load, on change and on Calculate", async () => {
    const sample = await run(load("tip-calculator.wrench"));
    expect(sample.get("TotalLabel", "caption")).toBe("Total: $46.00");
    sample.type("BillText", "text", "100");
    await sample.fire("BillText", "Change");
    expect(sample.get("TotalLabel", "caption")).toBe("Total: $115.00");
    sample.type("TipText", "text", "20.5");
    await sample.fire("CalcButton", "Click");
    expect(sample.get("TotalLabel", "caption")).toBe("Total: $120.50");
    sample.type("TipText", "text", "lots");
    await sample.fire("TipText", "Change");
    expect(sample.get("TotalLabel", "caption")).toBe("Enter a bill and a tip.");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Stopwatch", () => {
  test("Start arms the Timer, each tick counts a tenth, Reset zeroes", async () => {
    const sample = await run(load("stopwatch.wrench"));
    expect(sample.get("StartButton", "default")).toBe(true);
    expect(sample.get("ResetButton", "cancel")).toBe(true);
    await sample.fire("StartButton", "Click");
    expect(sample.get("Tick", "enabled")).toBe(true);
    expect(sample.get("StartButton", "caption")).toBe("&Stop");
    for (let i = 0; i < 12; i++) await sample.fire("Tick", "Timer");
    expect(sample.get("Display", "caption")).toBe("1.2");
    await sample.fire("StartButton", "Click");
    expect(sample.get("Tick", "enabled")).toBe(false);
    await sample.fire("ResetButton", "Click");
    expect(sample.get("Display", "caption")).toBe("0.0");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Reaction Test", () => {
  test("mouse and key events carry their arguments", async () => {
    const sample = await run(load("reaction-test.wrench"));
    // Reacting before green is too soon.
    await sample.fire("StartButton", "Click");
    expect(sample.get("StartButton", "enabled")).toBe(false);
    await sample.fire("Light", "MouseDown", [1, 0, 12, 34]);
    expect(sample.get("Result", "caption")).toBe("Too soon!");
    // Green, then a click: the handler saw x/y.
    await sample.fire("StartButton", "Click");
    await sample.fire("Delay", "Timer");
    expect(sample.get("Light", "backColor")).toBe("#00ff00");
    await sample.fire("Light", "MouseDown", [1, 0, 12, 34]);
    expect(String(sample.get("Result", "caption"))).toMatch(/^\d+ ms \(click at 12, 34\)$/);
    // Green, then Space (keyCode 32) through Form_KeyDown; other keys do nothing.
    await sample.fire("StartButton", "Click");
    await sample.fire("Delay", "Timer");
    await sample.fire("Form", "KeyDown", [65, 0]);
    expect(sample.get("Light", "backColor")).toBe("#00ff00");
    await sample.fire("Form", "KeyDown", [32, 0]);
    expect(String(sample.get("Result", "caption"))).toMatch(/ms \(Space\)$/);
    expect(sample.get("StartButton", "enabled")).toBe(true);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});

describe("Countdown", () => {
  test("InputBox sets the count, the Timer counts down, MsgBox answers go again", async () => {
    const sample = await run(load("countdown.wrench"), {
      inputbox: ["2", "abc", null],
      msgbox: ["yes"],
    });
    await sample.fire("StartButton", "Click");
    expect(sample.get("Display", "caption")).toBe("2");
    expect(sample.get("Tick", "enabled")).toBe(true);
    await sample.fire("Tick", "Timer");
    expect(sample.get("Display", "caption")).toBe("1");
    // Time's up → MsgBox (answered Yes) → asks again (answered "abc") → warns.
    await sample.fire("Tick", "Timer");
    expect(sample.get("Tick", "enabled")).toBe(false);
    expect(sample.messages).toEqual([
      "? How many seconds?",
      "Time's up! Again?",
      "? How many seconds?",
      '"abc" is not a number of seconds.',
    ]);
    // Cancel (null) does nothing.
    await sample.fire("StartButton", "Click");
    expect(sample.get("Tick", "enabled")).toBe(false);
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});
