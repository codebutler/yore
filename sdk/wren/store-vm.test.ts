// lib/store (sdk/lib/store.wren) on the real VM: a Store of a project's
// Record class — its live items, queries, selection, transactions and the
// undo history of inverse operations (F16 § 7, § 12.2). The file half
// (persist) runs headless in apps/wrench's sample tests through test-run.ts.

import { afterEach, expect, test } from "bun:test";
import { createTestVM, type TestVM } from "./test-vm.ts";
import { recordSource, type RecordUnit } from "./runtime/record-model.ts";

const todo: RecordUnit = {
  id: "r_todo",
  name: "Todo",
  fields: [
    { name: "text", type: "String" },
    { name: "done", type: "Bool", default: "false" },
  ],
  rules: [{ when: 'text.value.trim() != ""', message: "A todo needs text." }],
};

let vm: TestVM | null = null;
afterEach(async () => {
  await vm?.dispose();
  vm = null;
});

async function run(source: string): Promise<string> {
  vm = await createTestVM({ stdlib: true });
  await vm.interpret(
    `import "std/signal" for Signal\nimport "lib/store" for Store, Query\n${recordSource(todo)}\n${source}`,
  );
  const errors = vm.errors().map((e) => `${String(e.line)}: ${e.message}`);
  expect(errors).toEqual([]);
  return vm.output();
}

test("seed creates starting records without history steps", async () => {
  expect(
    await run(`
var s = Store.new(Todo).seed([{"text": "First", "done": false}, {"text": "Second", "done": true}])
System.print(s.count)
System.print(s.items.value.map {|t| "%(t.text.value):%(t.done.value)" }.toList)
System.print(s.history.timeline["steps"].count)
`),
  ).toBe("2\n[First:false, Second:true]\n0\n");
});

test("items, count and a formula over them follow add, insert, remove and move", async () => {
  expect(
    await run(`
var s = Store.new(Todo)
var seen = []
Signal.effect { seen.add(s.items.value.map {|t| t.text.value }.join(",")) }
var a = s.add(Todo.new("a"))
var b = s.add(Todo.new("b"))
s.insert(0, Todo.new("c"))
s.move(b, 0)
s.remove(a)
System.print(seen)
System.print(s.count)
System.print(s.history.timeline["steps"].map {|x| x["label"] }.toList)
System.print(s.history.timeline["position"])
`),
  ).toBe("[, a, a,b, c,a,b, b,c,a, b,c]\n2\n[Add, Add, Add, Move, Remove]\n5\n");
});

test("undo puts a step back as an unrecorded change; redo replays it; jumpTo walks", async () => {
  expect(
    await run(`
var s = Store.new(Todo)
var a = s.add(Todo.new("a"))
var b = s.add(Todo.new("b"))
s.remove(a)
System.print(s.history.undo())
System.print(s.items.value.map {|t| t.text.value }.toList)
System.print(s.history.canRedo)
System.print(s.history.redo())
System.print(s.items.value.map {|t| t.text.value }.toList)
s.history.jumpTo(0)
System.print(s.count)
s.history.jumpTo(2)
System.print(s.items.value.map {|t| t.text.value }.toList)
System.print(s.history.timeline["steps"].count)
System.print(s.history.undo())
System.print(s.history.undo())
System.print(s.history.undo())
`),
  ).toBe("true\n[a, b]\ntrue\ntrue\n[b]\n0\n[a, b]\n3\ntrue\ntrue\nfalse\n");
});

test("a record's cell edit is a store change: a labelled step, coalesced per burst, undone through the cell", async () => {
  expect(
    await run(`
var s = Store.new(Todo)
var a = s.add(Todo.new("a"))
a.done.set(true)
a.text.set("ab")
a.text.set("abc")
System.print(s.history.timeline["steps"].map {|x| x["label"] }.toList)
s.history.undo()
System.print(a.text.value)
s.history.undo()
System.print(a.done.value)
System.print(s.history.timeline["position"])
s.history.redo()
System.print(a.done.value)
`),
  ).toBe("[Add, done → true, text → abc]\na\nfalse\n1\ntrue\n");
});

test("transact makes many changes one step; a nested transact joins it; the error still aborts", async () => {
  expect(
    await run(`
var s = Store.new(Todo)
var a = s.add(Todo.new("a"))
s.transact("Tick all") {
  a.done.set(true)
  s.transact("inner") { s.add(Todo.new("b")) }
  s.add(Todo.new("c"))
}
System.print(s.history.timeline["steps"].map {|x| x["label"] }.toList)
s.history.undo()
System.print("%(s.count) %(a.done.value)")
var f = Fiber.new {
  s.transact("Boom") {
    s.add(Todo.new("d"))
    Fiber.abort("boom")
  }
}
f.try()
System.print(f.error)
System.print(s.history.timeline["steps"].map {|x| x["label"] }.toList)
System.print(s.count)
`),
  ).toBe("[Add, Tick all]\n1 false\nboom\n[Add, Boom]\n2\n");
});

test("where and sortBy are live queries; find; selection clears with its record; valid", async () => {
  expect(
    await run(`
var s = Store.new(Todo)
var a = s.add(Todo.new("pear"))
var b = s.add(Todo.new("apple"))
var open = s.where {|t| !t.done.value }
var byName = s.sortBy {|t| t.text.value }
var seen = []
Signal.effect { seen.add(open.count) }
a.done.set(true)
System.print(seen)
System.print(byName.items.value.map {|t| t.text.value }.toList)
System.print(open.first.text.value)
System.print(open.where {|t| t.text.value.startsWith("a") }.count)
System.print(s.find {|t| t.done.value }.text.value)
System.print(s.find {|t| t.text.value == "x" })
s.selection.set(b)
System.print(s.selection.value.text.value)
s.remove(b)
System.print(s.selection.value)
System.print(s.valid.value)
a.text.set("  ")
System.print(s.valid.value)
System.print(s.state.value)
System.print(s)
`),
  ).toBe(
    "[2, 1]\n[apple, pear]\napple\n1\npear\nnull\napple\nnull\ntrue\nfalse\nready\nStore(1 items)\n",
  );
});

test("the history reports changes to subscribers, and clear starts it over with a reason", async () => {
  expect(
    await run(`
var s = Store.new(Todo)
var n = 0
var stop = s.history.subscribe { n = n + 1 }
s.add(Todo.new("a"))
s.history.undo()
s.history.clear("Reloaded")
System.print(n)
var t = s.history.timeline
System.print("%(t["steps"].count) %(t["position"]) %(t["reset"]["label"]) %(t["enabled"])")
stop.call()
s.add(Todo.new("b"))
System.print(n)
`),
  ).toBe("3\n0 0 Reloaded true\n3\n");
});

test("a record keeps its id across undo and redo of its removal and insertion", async () => {
  expect(
    await run(`
var s = Store.new(Todo)
var a = s.add(Todo.new("a"))
var b = s.add(Todo.new("b"))
var start = s.ids
s.remove(a)
s.history.undo()
System.print(s.ids.join(",") == start.join(","))
s.history.redo()
s.history.undo()
System.print(s.ids.join(",") == start.join(","))
s.history.jumpTo(1)
s.history.redo()
System.print(s.ids.join(",") == start.join(","))
s.clear()
s.history.undo()
System.print(s.ids.join(",") == start.join(","))
`),
  ).toBe("true\ntrue\ntrue\ntrue\n");
});
