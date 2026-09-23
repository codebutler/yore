// Every sample under samples/ is a committed project AND an acceptance
// fixture: it must parse, its generated prelude and form text must compile on
// the real Wren VM, and its handlers must do what the sample promises. The
// host here is an in-memory stand-in for runtime.ts's bridge (same prelude,
// same coercion), so what is asserted is the Wren the user would run.

import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { createTestVM } from "../../wren/test-vm.ts";
import { CONTROL_TYPES, controlType, type PropValue } from "./controls/registry.ts";
import { findClass, handlersFor, outline } from "./code-model.ts";
import { parseForm, type FormDoc } from "./form-model.ts";
import {
  FORM_ID,
  bootSource,
  dispatchSource,
  eventObjects,
  preludeSource,
  runtimeProps,
} from "./prelude.ts";
import { coerceRuntimeValue } from "./run-bridge.ts";
import {
  printerEndDoc,
  printerGet,
  printerInit,
  printerNewPage,
  printerPrint,
  printerSet,
  type PrinterDoc,
} from "./print-model.ts";

const DIR = new URL("./samples/", import.meta.url);
const TYPES = CONTROL_TYPES.map((t) => t.type);

function load(file: string): FormDoc {
  return parseForm(readFileSync(new URL(file, DIR), "utf8"));
}

/** Boot a sample the way runtime.ts does, over an in-memory property store. */
async function run(
  doc: FormDoc,
  answers: { inputbox?: (string | null)[]; msgbox?: string[] } = {},
) {
  const values = new Map<string, Record<string, PropValue>>();
  for (const c of doc.controls) values.set(c.id, { ...c.props });
  const byName = new Map(doc.controls.map((c) => [c.name, c]));
  const messages: string[] = [];
  // The Printer runs on the runtime's own reducer; endDoc keeps the document.
  let printer = printerInit();
  const printed: PrinterDoc[] = [];
  const calls: unknown[] = [];
  const vm = await createTestVM({
    stdlib: true,
    library: preludeSource(doc.controls, TYPES),
    methods: {
      "wrench.get": (json) => {
        const [id, key] = JSON.parse(json) as [string, string];
        if (id === FORM_ID) return JSON.stringify(key === "name" ? doc.form.name : null);
        return JSON.stringify(values.get(id)?.[key] ?? null);
      },
      "wrench.set": (json) => {
        const [id, key, raw] = JSON.parse(json) as [string, string, unknown];
        const control = doc.controls.find((c) => c.id === id)!;
        const prop = runtimeProps(controlType(control.type).props).find((p) => p.key === key)!;
        values.get(id)![key] = coerceRuntimeValue(control.name, prop, raw);
        return "null";
      },
      "wrench.msgbox": (json) => {
        messages.push((JSON.parse(json) as { prompt: string }).prompt);
        return JSON.stringify(answers.msgbox?.shift() ?? "ok");
      },
      "wrench.printer": (json) => {
        const [op, key, value] = JSON.parse(json) as [string, string?, unknown?];
        if (op === "print") printer = printerPrint(printer, String(key));
        else if (op === "newPage") printer = printerNewPage(printer);
        else if (op === "get") return JSON.stringify(printerGet(printer, String(key)));
        else if (op === "set") printer = printerSet(printer, String(key), value);
        else if (op === "endDoc") {
          const { doc: sent, next } = printerEndDoc(printer);
          printer = next;
          if (sent) printed.push(sent);
        }
        return "null";
      },
      "wrench.call": (json) => {
        calls.push(JSON.parse(json));
        return "null";
      },
      "wrench.inputbox": (json) => {
        messages.push(`? ${(JSON.parse(json) as { prompt: string }).prompt}`);
        return JSON.stringify(answers.inputbox?.shift() ?? null);
      },
    },
  });
  const handlers = handlersFor(outline(doc.code), doc.form.name, eventObjects(doc.controls));
  expect(await vm.interpret(doc.code)).toBe(0);
  const cls = findClass(outline(doc.code), doc.form.name)!;
  const ctor = cls.members.some((m) => m.kind === "constructor" && m.name === "new");
  const boot = [...handlers.values()].map((h) => ({
    method: h.member.name,
    arity: h.member.params.length,
  }));
  expect(await vm.interpret(bootSource(doc.form.name, ctor, boot), { library: true })).toBe(0);
  const fire = async (object: string, event: string, args: unknown[] = []) => {
    const handler = handlers.get(`${object}_${event}`);
    if (!handler) return;
    expect(
      await vm.interpret(dispatchSource(object, event, args, handler.member.params.length), {
        library: true,
      }),
    ).toBe(0);
  };
  return {
    vm,
    messages,
    printed,
    calls,
    fire,
    get: (name: string, key: string) => values.get(byName.get(name)!.id)![key],
    /** What the user typing / picking writes back. */
    type: (name: string, key: string, value: PropValue) => {
      values.get(byName.get(name)!.id)![key] = value;
    },
  };
}

test("every sample parses, and its prelude and code compile", async () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".wrench"));
  expect(files.sort()).toEqual([
    "countdown.wrench",
    "hello.wrench",
    "print-demo.wrench",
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
    await sample.fire("Form", "Load");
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
    await sample.fire("Form", "Load");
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
    await sample.fire("Form", "Load");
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

describe("Print Demo", () => {
  test("Print Form calls printForm; Print List sends a two-page Printer document", async () => {
    const sample = await run(load("print-demo.wrench"));
    await sample.fire("PrintFormButton", "Click");
    expect(sample.calls).toEqual([[FORM_ID, "printForm", []]]);
    expect(sample.get("Status", "caption")).toBe("Sent the form to the printer.");

    sample.type("NotesText", "text", "Milk\n  Eggs \n\nTea");
    await sample.fire("PrintListButton", "Click");
    expect(sample.printed).toHaveLength(1);
    const [doc] = sample.printed;
    expect(doc!.pages.map((page) => page.map((line) => line.text))).toEqual([
      ["Shopping List", "3 items", "", "1. Milk", "2. Eggs", "3. Tea"],
      ["Page 2: the list as typed", "Milk", "  Eggs ", "", "Tea"],
    ]);
    expect(doc!.pages[0]![0]!.font).toMatchObject({ fontSize: 28, fontBold: true });
    expect(doc!.pages[1]![0]!.font).toMatchObject({ fontName: "code", fontItalic: true });
    expect(sample.get("Status", "caption")).toBe("Printed 3 items on 2 pages.");
    expect(sample.vm.errors()).toEqual([]);
    sample.vm.dispose();
  });
});
