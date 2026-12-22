// Type annotations (T1 of docs/superpowers/plans/2026-09-29-wren-type-hints.md)
// are grammar in the codebutler/wren fork: parsed and erased. These tests run
// the vendored wasm, so they fail if vendor/wren was built from a fork commit
// without the grammar. The fork's own suite holds the bytecode of an annotated
// program identical to the plain one; here the point is that pc's VM, on
// both backends, and the editor's compile check accept annotated Wren.

import { afterEach, describe, expect, test } from "bun:test";
import { checkWren } from "./compile-check.ts";
import { createTestVM as createVMForTest, type TestVM } from "./test-vm.ts";

// One program touching every site of the design's § 2.3 table.
const ANNOTATED = `
record Contact { name as String, phone as String or Null }
record Page(of T) {
  items as List(of T)
  next as String or Null
}

class Store(of K) {
  construct new() { _keys = [] }
  keep(key as K) { _keys.add(key) }
  keys as List(of K) { _keys }
}

class Stack(of T, V as Object) is Store(of T) {
  _items as List(of T)
  __made as Num

  construct new(label as String) {
    super()
    _items = []
    _label = label
    __made = __made == null ? 1 : __made + 1
  }
  push(item as T) { _items.add(item) }
  pop() as T or Null { _items.count == 0 ? null : _items.removeAt(-1) }
  count as Num { _items.count }
  label=(value as String) { _label = value }
  label as String { _label }
  [index as Num] as T { _items[index] }
  [index as Num]=(value as T) { _items[index] = value }
  +(other as Stack(of T, V)) as Stack(of T, V) {
    for (item as T in other.items_) push(item)
    return this
  }
  items_ as List(of T) { _items }
  map(of U)(fn as Fn(T) as U) as List(of U) { _items.map(fn).toList }
  static made as Num { __made }
  static pick(side as "left" or "right") as String { side }
}

var a as Stack(of Num, Object) = Stack.new("a")
a.push(1)
a.push(2)
var b as Stack(of Num, Object) or Null = Stack.new("b")
b.push(3)
a = a + b
a[0] = 10
a.label = "renamed"
var keep as Fn(Num) as Bool = Fn.new {|n as Num| n > 2 }
var tens as List(of Num) = a.map {|n as Num| n * 10 }
var contact as Contact = {"name": "Ada", "phone": null}
var of = "of"
var or = "or"
System.print("%(a.label) %(a.count) %(a[0]) %(a.pop()) %(tens)")
System.print("%(tens.where(keep).toList) %(Stack.made) %(Stack.pick("left"))")
System.print("%(contact["name"]) %(of) %(or)")
`;

const EXPECTED = "renamed 3 10 3 [100, 20, 30]\n[100, 20, 30] 2 left\nAda of or\n";

const vms: TestVM[] = [];
afterEach(async () => {
  for (const vm of vms.splice(0)) await vm.dispose();
});

describe.each(["main", "worker"] as const)("%s backend", (thread) => {
  async function createTestVM() {
    const vm = await createVMForTest({ thread });
    vms.push(vm);
    return vm;
  }

  test("an annotated program runs", async () => {
    const vm = await createTestVM();
    expect(await vm.interpret(ANNOTATED)).toBe(0);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe(EXPECTED);
  });

  test("with checkAnnotations, a value that does not fit aborts with a TypeError", async () => {
    const source = `class Contact {
  construct new(name as String) { _name = name }
  name as String { _name }
}
class Book {
  static add(c as Contact) { System.print(c.name) }
  static count as Num { "many" }
}
Book.add(Contact.new("Ada"))
System.print(Fiber.new { Book.count }.try())
Book.add(3)
`;
    const checked = await createVMForTest({ thread, checkAnnotations: true });
    vms.push(checked);
    expect(await checked.interpret(source)).toBe(2);
    expect(checked.output()).toBe("Ada\nTypeError: expected Num from count, got String\n");
    expect(checked.errors()[0]?.message).toBe("TypeError: expected Contact for 'c', got Num");
    // Off (the default), nothing is tested.
    const plain = await createTestVM();
    expect(await plain.interpret(source)).toBe(2);
    expect(plain.output()).toBe("Ada\nmany\n");
    expect(plain.errors()[0]?.message).toContain("Num does not implement 'name'");
  });

  test("with checkAnnotations, a value class's record twin admits a Map with its keys", async () => {
    // SidebarGroup is a value class with a record twin (T9b): the editor lets
    // a method declared `as SidebarGroup` return a Map literal, and so does
    // the run-time check (the class's generated `static admits`).
    const checked = await createVMForTest({ thread, stdlib: true, checkAnnotations: true });
    vms.push(checked);
    const source = `import "gui/lists" for SidebarGroup
class Shelf {
  static group(label as String) as SidebarGroup { {"header": label, "items": []} }
  static stray() as SidebarGroup { {"label": "x", "items": []} }
  static short() as SidebarGroup { {"header": "x"} }
  static number() as SidebarGroup { 3 }
}
System.print(Shelf.group("Feeds")["header"])
System.print(Fiber.new { Shelf.stray() }.try())
System.print(Fiber.new { Shelf.short() }.try())
System.print(Fiber.new { Shelf.number() }.try())
`;
    expect(await checked.interpret(source)).toBe(0);
    expect(checked.output()).toBe(
      [
        "Feeds",
        "TypeError: expected SidebarGroup from stray(), got Map",
        "TypeError: expected SidebarGroup from short(), got Map",
        "TypeError: expected SidebarGroup from number(), got Num",
        "",
      ].join("\n"),
    );
  });

  test("a malformed annotation is a compile error naming the gap", async () => {
    const vm = await createTestVM();
    expect(await vm.interpret("var total as List(Num) = []")).toBe(1);
    expect(vm.errors()).toEqual([
      {
        type: 0,
        module: "main",
        line: 1,
        message: "Error at '(': Expect 'of' after '(' in type arguments.",
      },
    ]);
  });
});

test("the editor's compile check accepts annotated Wren", async () => {
  expect(await checkWren(ANNOTATED)).toEqual([]);
  expect(await checkWren("class A {\n  construct new() as A {}\n}")).toEqual([
    { line: 2, message: "Error at 'as': A constructor cannot have a return type." },
  ]);
});
