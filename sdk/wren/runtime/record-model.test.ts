// A project's Records (F16 § 3): the editor text they read and write, their
// file form, and the class each generates — compiled and run on the real
// VM: cells, from/data, rules as problems/valid, a rule that sets a cell.

import { afterEach, describe, expect, test } from "bun:test";
import { createTestVM, type TestVM } from "../test-vm.ts";
import {
  formatFields,
  formatRules,
  parseFields,
  parseRecordUnit,
  parseRules,
  recordRecord,
  recordSource,
  type RecordUnit,
} from "./record-model.ts";

const todo: RecordUnit = {
  id: "r_1",
  name: "Todo",
  fields: [
    { name: "text", type: "String" },
    { name: "done", type: "Bool", default: "false" },
    { name: "tags", type: "List(of String)", default: "[]" },
  ],
  rules: [
    { when: 'text.value.trim() != ""', message: "A todo needs text." },
    { when: "tags.value.count <= 3", message: "At most three tags." },
  ],
};

describe("the editor text", () => {
  test("fields: name as Type, with or without a default; errors say why", () => {
    const text = formatFields(todo.fields);
    expect(text).toBe("text as String\ndone as Bool = false\ntags as List(of String) = []");
    expect(parseFields(text)).toEqual(todo.fields);
    expect(parseFields("")).toEqual([]);
    expect(parseFields("Text as String")).toMatch(/not a field name/);
    expect(parseFields("done as Bool\ndone as Num")).toMatch(/listed twice/);
    expect(parseFields("data as String")).toMatch(/member every record has/);
    expect(parseFields("n as Nope(")).toMatch(/not a type/);
    expect(parseFields("n as Num =")).toMatch(/nothing follows the =/);
    expect(parseFields("just words")).toMatch(/not name as Type/);
  });

  test("rules: when => message", () => {
    const text = formatRules(todo.rules);
    expect(text).toBe(
      'text.value.trim() != "" => A todo needs text.\ntags.value.count <= 3 => At most three tags.',
    );
    expect(parseRules(text)).toEqual(todo.rules);
    expect(parseRules("x.value > 1")).toMatch(/not when => message/);
    expect(parseRules(" => Missing")).toMatch(/formula before/);
    expect(parseRules("x.value > 1 => ")).toMatch(/message after/);
  });

  test("the file form round-trips, and omits what is empty", () => {
    const raw = recordRecord(todo);
    expect(raw).toEqual({
      id: "r_1",
      name: "Todo",
      fields: [
        { name: "text", type: "String" },
        { name: "done", type: "Bool", default: "false" },
        { name: "tags", type: "List(of String)", default: "[]" },
      ],
      rules: [
        { when: 'text.value.trim() != ""', message: "A todo needs text." },
        { when: "tags.value.count <= 3", message: "At most three tags." },
      ],
    });
    expect(parseRecordUnit(raw as Record<string, unknown>, "records[0].")).toEqual(todo);
    expect(recordRecord({ ...todo, rules: [] })).not.toHaveProperty("rules");
    expect(() => parseRecordUnit({ id: "r", name: "todo", fields: [] }, "records[0].")).toThrow(
      /capital letter/,
    );
    expect(() => parseRecordUnit({ id: "r", name: "TodoData", fields: [] }, "records[0].")).toThrow(
      /ends in Data/,
    );
  });
});

describe("the generated class, on the VM", () => {
  let vm: TestVM | null = null;
  afterEach(async () => {
    await vm?.dispose();
    vm = null;
  });

  async function run(source: string): Promise<{ out: string; errors: string[] }> {
    vm = await createTestVM({ stdlib: true });
    await vm.interpret(`import "std/signal" for Signal\n${recordSource(todo)}\n${source}`);
    return { out: vm.output(), errors: vm.errors().map((e) => `${String(e.line)}: ${e.message}`) };
  }

  test("new takes the required fields; cells; data and from; rules as problems and valid", async () => {
    const r = await run(`
var t = Todo.new("Milk")
System.print(t.text.value)
System.print(t.done.value)
System.print(t.tags.value)
t.done.set(true)
System.print("%(t.data["text"]) %(t.data["done"]) %(t.data["tags"]) %(t.data.count)")
var back = Todo.from({"text": "Eggs", "done": true})
System.print("%(back.text.value) %(back.done.value) %(back.tags.value)")
System.print(t.valid)
System.print(t.problems.value)
t.text.set("   ")
t.tags.set(["a", "b", "c", "d"])
System.print(t.problems.value)
System.print(t.valid)
Signal.effect { System.print("problems now %(t.problems.value.count)") }
t.text.set("Bread")
System.print(t)
`);
    expect(r.errors).toEqual([]);
    expect(r.out).toBe(
      [
        "Milk",
        "false",
        "[]",
        "Milk true [] 3",
        "Eggs true []",
        "true",
        "[]",
        "[A todo needs text., At most three tags.]",
        "false",
        "problems now 2",
        "problems now 1",
        "Todo(text: Bread, done: true, tags: [a, b, c, d])",
        "",
      ].join("\n"),
    );
  });

  test("a rule's message is text: a percent sign is one, and nothing in it runs", async () => {
    const message = 'At most 50% off, not %(System.print("ran"))';
    vm = await createTestVM({ stdlib: true });
    const unit = { ...todo, rules: [{ when: "false", message }] };
    await vm.interpret(`import "std/signal" for Signal\n${recordSource(unit)}
System.print(Todo.new("x").problems.value)
`);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe(`[${message}]\n`);
  });

  test("a rule may not change a cell: the formula error names the record", async () => {
    vm = await createTestVM({ stdlib: true });
    const bad: RecordUnit = {
      ...todo,
      rules: [{ when: "done.set(true) == null", message: "never" }],
    };
    await vm.interpret(`import "std/signal" for Signal\n${recordSource(bad)}
var t = Todo.new("x")
var f = Fiber.new { t.valid }
f.try()
System.print(f.error)
`);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe(
      "Todo.problems is a formula: it may not change a cell. Set it from a handler or an effect.\n",
    );
  });
});
