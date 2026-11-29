import { required as requireFixture } from "../std/testing/required.ts";
// std/signal (sdk/std/signal.wren) on the real VM: the reactive core a
// script's bind<Prop>(signal) and each(signal) run on, and its parity with
// sdk/std/signal.ts — every TypeScript export has its Wren spelling.

import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-api";
import { HAND_WRITTEN_TWINS, parseWrenClasses } from "./reference.ts";
import { createTestVM, type TestVM } from "./test-vm.ts";

let vm: TestVM | null = null;
afterEach(async () => {
  await vm?.dispose();
  vm = null;
});

async function run(source: string): Promise<string> {
  vm = await createTestVM({ stdlib: true });
  await vm.interpret(`import "std/signal" for Signal, Computed\n${source}`);
  const errors = vm.errors().map((e) => `${String(e.line)}: ${e.message}`);
  expect(errors).toEqual([]);
  return vm.output();
}

test("a signal, a computed that reads it at once, an effect that follows it", async () => {
  expect(
    await run(`
var count = Signal.new(1)
var double = Signal.computed { count.value * 2 }
var seen = []
var stop = Signal.effect { seen.add(double.value) }
count.value = 5
System.print(double.value)
count.set(5)
stop.call()
count.value = 7
System.print(seen)
System.print(count.get)
`),
  ).toBe("10\n[2, 10]\n7\n");
});

test("untrack, onCleanup, root", async () => {
  expect(
    await run(`
var a = Signal.new(1)
var b = Signal.new(10)
var runs = 0
Signal.effect {
  runs = runs + 1
  a.value
  Signal.untrack { b.value }
  Signal.onCleanup { System.print("cleanup") }
}
b.value = 11
a.value = 2
Signal.root {|dispose|
  Signal.effect { Signal.onCleanup { System.print("root gone") } }
  dispose.call()
}
System.print(runs)
`),
  ).toBe("cleanup\nroot gone\n2\n");
});

test("mapArray keeps what it made of an item kept by identity", async () => {
  expect(
    await run(`
var x = {"n": 1}
var y = {"n": 2}
var list = Signal.new([x])
var made = 0
var rows = Signal.mapArray(Fn.new { list.value }) {|item|
  made = made + 1
  Signal.onCleanup { System.print("gone %(item["n"])") }
  return "row %(item["n"])"
}
System.print(rows.call())
list.value = [y, x]
System.print(rows.call())
list.value = [y]
System.print(rows.call())
System.print(made)
`),
  ).toBe("[row 1]\n[row 2, row 1]\ngone 1\n[row 2]\n2\n");
});

test("mapArray matches values by value and repeated items in order, and objects across moves", async () => {
  expect(
    await run(`
var a = {"n": "a"}
var b = {"n": "b"}
var list = Signal.new([1, "x", a, b, a, 2])
var made = 0
var rows = Signal.mapArray(Fn.new { list.value }) {|item, i|
  made = made + 1
  return "%(item is Map ? item["n"] : item)@%(i)"
}
System.print(rows.call())
// Values found by value, the two a's in order, b moved to the front.
list.value = [b, 2, a, "x", a, 1, 3]
System.print(rows.call())
System.print(made)
`),
  ).toBe("[1@0, x@1, a@2, b@3, a@4, 2@5]\n[b@3, 2@5, a@2, x@1, a@4, 1@0, 3@6]\n7\n");
});

test("mapArray stays linear as a list of objects grows, shrinks, is replaced and reversed", async () => {
  // It once looked every new item up in the whole old list: a list growing
  // from 2,000 to 4,000 rows took seconds.
  const ms = await run(`
class Item {
  construct new(n) { _n = n }
}
var list = Signal.new([])
var rows = Signal.mapArray(Fn.new { list.value }) {|item| item }
var items = (1..4000).map {|n| Item.new(n) }.toList
list.value = items.take(2000).toList
rows.call()
var t = System.clock
list.value = items
rows.call()
list.value = items.skip(1).toList
rows.call()
// Every object replaced, then the same objects reversed: Object.hash keys
// them, so neither scans the old list.
list.value = (1..4000).map {|n| Item.new(n) }.toList
rows.call()
list.value = list.value[-1..0]
rows.call()
System.print(((System.clock - t) * 1000).round)
`);
  expect(Number(ms)).toBeLessThan(1000);
});

test("two-phase set: the diamond runs an effect once, against consistent computeds", async () => {
  expect(
    await run(`
var a = Signal.new(1)
var b = Signal.computed { a.value * 2 }
var c = Signal.computed { a.value + 1 }
var runs = 0
Signal.effect {
  runs = runs + 1
  System.print("%(b.value) %(c.value)")
}
a.set(5)
System.print(runs)
`),
  ).toBe("2 2\n10 6\n2\n");
});

test("an effect that reads a signal and a computed of it runs once per set", async () => {
  expect(
    await run(`
var a = Signal.new(1)
var double = Signal.computed { a.value * 2 }
var seen = []
Signal.effect { seen.add("%(a.value):%(double.value)") }
a.set(2)
a.set(3)
System.print(seen)
`),
  ).toBe("[1:2, 2:4, 3:6]\n");
});

test("batch: many sets, one flush; a set inside an effect joins the flush", async () => {
  expect(
    await run(`
var first = Signal.new("Ada")
var last = Signal.new("Lovelace")
var runs = 0
Signal.effect {
  runs = runs + 1
  System.print("%(first.value) %(last.value)")
}
Signal.batch {
  first.value = "Grace"
  last.value = "Hopper"
}
var n = Signal.new(0)
var echo = Signal.new(0)
Signal.effect { echo.set(n.value * 10) }
Signal.effect { System.print("echo %(echo.value)") }
n.set(2)
System.print(runs)
`),
  ).toBe("Ada Lovelace\nGrace Hopper\necho 0\necho 20\n2\n");
});

test("binding a property again replaces the earlier binding, per object and property", async () => {
  expect(
    await run(`
class Thing {
  construct new(id) { _id = id }
  id_ { _id }
}
var one = Thing.new("one")
var two = Thing.new("two")
var first = Signal.new(1)
var second = Signal.new(2)
var log = []
Signal.bind_(one, "enabled", first) {|v| log.add("one.enabled=%(v)") }
Signal.bind_(one, "checked", first) {|v| log.add("one.checked=%(v)") }
Signal.bind_(two, "enabled", first) {|v| log.add("two.enabled=%(v)") }
Signal.bind_(one, "enabled", second) {|v| log.add("one.enabled=%(v)") }
log.clear()
// The replaced source no longer reaches one.enabled; the others still follow it.
first.set(10)
System.print(log)
log.clear()
second.set(20)
System.print(log)
`),
  ).toBe("[one.checked=10, two.enabled=10]\n[one.enabled=20]\n");
});

test("a bind is released with the scope that made it", async () => {
  expect(
    await run(`
class Thing {
  construct new(id) { _id = id }
  id_ { _id }
}
var source = Signal.new(1)
var log = []
var thing = Thing.new("t")
var dispose = Signal.root {|stop|
  Signal.bind_(thing, "enabled", source) {|v| log.add(v) }
  return stop
}
System.print(Signal.bindCount_)
source.set(2)
dispose.call()
System.print(Signal.bindCount_)
source.set(3)
System.print(log)
// A bind that a later bind replaced is not removed by the older scope ending.
var older = Signal.root {|stop|
  Signal.bind_(thing, "enabled", source) {|v| log.add("older %(v)") }
  return stop
}
var newer = Signal.root {|stop|
  Signal.bind_(thing, "enabled", source) {|v| log.add("newer %(v)") }
  return stop
}
older.call()
System.print(Signal.bindCount_)
log.clear()
source.set(4)
System.print(log)
newer.call()
System.print(Signal.bindCount_)
`),
  ).toBe("1\n0\n[1, 2]\n1\n[newer 4]\n0\n");
});

test("a formula may not change a cell; a formula that reaches itself is a CycleError", async () => {
  vm = await createTestVM({ stdlib: true });
  await vm.interpret(`import "std/signal" for Signal
var a = Signal.new(1)
var bad = Signal.computed(Fn.new { a.set(2) }, "bad")
var f = Fiber.new { bad.value }
f.try()
System.print(f.error)
var x = null
var y = null
x = Signal.computed(Fn.new { y.value + 1 }, "x")
y = Signal.computed(Fn.new { x.value + 1 }, "y")
var g = Fiber.new { x.value }
g.try()
System.print(g.error)
`);
  expect(vm.errors()).toEqual([]);
  expect(vm.output()).toBe(
    "bad is a formula: it may not change a cell. Set it from a handler or an effect.\nCycleError: x → y → x\n",
  );
});

/** A Wren stand-in for a list with the on-request rows API (Repeater's
 *  shape): every key's row is realized, a key that leaves is released, and
 *  a pick whose key leaves is cleared with a null change. */
const FAKE_LIST = `
class Row_ {
  construct new() { _kids = [] }
  child(w) { _kids.add(w) }
  kids { _kids }
  dispose() { _gone = true }
  gone { _gone == true }
}
class Req_ {
  construct new(index, key, row) {
    _index = index
    _key = key
    _row = row
  }
  index { _index }
  key { _key }
  row { _row }
}
class Thing_ {
  construct new(name) { _name = name }
  name { _name }
  dispose() {}
  toString { _name }
}
class FakeList {
  construct new(id) {
    _id = id
    _keys = []
    _rows = {}
    _needed = []
    _released = []
    _change = []
  }
  id_ { _id }
  rowsState_ { _rowsState }
  rowsState_=(value) { _rowsState = value }
  rows { _keys.map {|k| _rows[k] }.toList }
  // As a generated list's rowKeys and spliceRowKeys are: the keys set,
  // then Signal.keysSet_ (a list bound to items owns its keys).
  rowKeys(keys) {
    setKeys_(keys)
    Signal.keysSet_(this)
    return this
  }
  setKeys_(keys) {
    for (i in 0..._keys.count) {
      var k = _keys[i]
      if (!keys.contains(k)) {
        var r = _rows.remove(k)
        for (f in _released) f.call(Req_.new(i, k, r))
      }
    }
    _keys = keys.toList
    if (!_deferred) realize()
    if (_picked != null && !_keys.contains(_picked)) {
      _picked = null
      for (f in _change) f.call(null)
    }
  }
  spliceRowKeys(at, removed, keys, expected) {
    _splices = (_splices == null ? 0 : _splices) + 1
    if (expected != _keys.count) Fiber.abort("expected %(expected) rows, the list has %(_keys.count)")
    setKeys_(_keys[0...at] + keys + _keys[(at + removed)...(_keys.count)])
    Signal.keysSet_(this)
    return this
  }
  splices { _splices == null ? 0 : _splices }
  // Realizes every key's row (at once, or when the test says: a list that
  // builds its rows later, as the page does, outside the program's effects).
  deferred { _deferred = true }
  realize() {
    for (i in 0..._keys.count) {
      var k = _keys[i]
      if (!_rows.containsKey(k)) {
        var r = Row_.new()
        _rows[k] = r
        for (f in _needed) f.call(Req_.new(i, k, r))
      }
    }
  }
  selectedKey(k) {
    _picked = k
    return this
  }
  getSelectedKey() { _picked }
  selectedIndex { _picked == null ? null : _keys.indexOf(_picked) }
  onRowNeeded(f) { _needed.add(f) }
  onRowReleased(f) { _released.add(f) }
  onSelectionChange(f) { _change.add(f) }
  userPicks(i) {
    _picked = _keys[i]
    for (f in _change) f.call(i)
  }
  // A second row for the key at i, live beside the first (a drop-down's
  // face and its open popup show the picked item at once).
  extraRow(i) {
    var r = Row_.new()
    for (f in _needed) f.call(Req_.new(i, _keys[i], r))
    return r
  }
  dropExtra(i, r) {
    for (f in _released) f.call(Req_.new(i, _keys[i], r))
  }
}
`;

test("rows_ keeps a row per item by identity", async () => {
  expect(
    await run(`${FAKE_LIST}
var a = Thing_.new("a")
var b = Thing_.new("b")
var c = Thing_.new("c")
var items = Signal.new([a, b, c])
var list = FakeList.new("l1")
var builds = 0
var cells = {}
Signal.rows_(list, items) {|item, index|
  builds = builds + 1
  cells[item.name] = Signal.rowIndex_
  return Thing_.new("row %(item.name) %(index)")
}
var before = list.rows
items.set([Thing_.new("x"), a, b, c])
var after = list.rows
System.print(builds)
System.print(Object.same(before[0], after[1]) && Object.same(before[2], after[3]))
System.print(before.any {|r| r.gone })
// A moved row's index is live.
System.print([cells["a"].value, cells["c"].value])
items.set([c, a])
System.print(builds)
System.print(before[1].gone)
System.print([cells["c"].value, cells["a"].value])
`),
  ).toBe("4\ntrue\nfalse\n[1, 3]\n4\ntrue\n[0, 1]\n");
});

test("keys the program gives a list bound to items go whole at the next change of items", async () => {
  // The program's own rowKeys puts the widget's keys out of step with the
  // items': the next change sends the items' keys whole, never a splice of
  // keys the widget does not hold. Before and after, changes splice.
  expect(
    await run(`${FAKE_LIST}
var items = Signal.new(["a", "b"])
var list = FakeList.new("l9")
Signal.rows_(list, items) {|item| Thing_.new("row " + item) }
items.set(items.value + ["c"])
System.print(list.splices)
list.rowKeys(["x", "y", "z", "w"])
items.set(items.value + ["d"])
System.print(list.splices)
System.print(list.rows.map {|r| r.kids.isEmpty ? "(none)" : r.kids[0].toString }.toList)
items.set(items.value + ["e"])
System.print(list.splices)
System.print(list.rows.map {|r| r.kids.isEmpty ? "(none)" : r.kids[0].toString }.toList)
`),
  ).toBe("1\n1\n[row a, row b, row c, row d]\n2\n[row a, row b, row c, row d, row e]\n");
});

test("rows_ again on the same widget follows the new source once", async () => {
  expect(
    await run(`${FAKE_LIST}
var list = FakeList.new("l5")
var first = Signal.new(["a"])
var second = Signal.new(["b", "c"])
var stop = Signal.root {|dispose|
  Signal.rows_(list, first) {|item| Thing_.new("old " + item) }
  return dispose
}
stop.call()
Signal.rows_(list, second) {|item| Thing_.new("new " + item) }
System.print(list.rows.map {|r| r.kids.map {|k| k.name }.toList }.toList)
first.set(["z"])
System.print(list.rows.count)
`),
  ).toBe("[[new b], [new c]]\n2\n");
});

test("two equal strings are two rows", async () => {
  expect(
    await run(`${FAKE_LIST}
var items = Signal.new(["Ada", "Ada"])
var list = FakeList.new("l2")
var builds = 0
Signal.rows_(list, items) {|item|
  builds = builds + 1
  return Thing_.new(item)
}
var before = list.rows
System.print(before.count)
items.set(["Ada", "Ada", "Bo"])
var after = list.rows
System.print([after.count, builds])
System.print(Object.same(before[0], after[0]) && Object.same(before[1], after[1]))
`),
  ).toBe("2\n[3, 3]\ntrue\n");
});

test("a pick follows its item and leaves with it", async () => {
  expect(
    await run(`${FAKE_LIST}
var a = Thing_.new("a")
var b = Thing_.new("b")
var items = Signal.new([a, b])
var list = FakeList.new("l3")
var picked = Signal.new(null)
Signal.rows_(list, items) {|item| Thing_.new(item.name) }
Signal.pickLink_(list, picked)
picked.set(b)
System.print(list.selectedIndex)
items.set([Thing_.new("z"), a, b])
System.print([list.selectedIndex, Signal.pick_(list)])
list.userPicks(1)
System.print([picked.value, Signal.pick_(list)])
items.set([b])
System.print([picked.value, list.selectedIndex])
`),
  ).toBe("1\n[2, b]\n[a, a]\n[null, null]\n");
});

test("a changed copy drops the pick, never moves it to a neighbour", async () => {
  expect(
    await run(`${FAKE_LIST}
var a = Thing_.new("a")
var b = Thing_.new("b")
var c = Thing_.new("c")
var items = Signal.new([a, b, c])
var list = FakeList.new("l4")
var picked = Signal.new(null)
Signal.rows_(list, items) {|item| Thing_.new(item.name) }
Signal.pickLink_(list, picked)
list.userPicks(1)
System.print(picked.value)
items.set([a, Thing_.new("b"), c])
System.print([picked.value, list.selectedIndex, Signal.pick_(list)])
`),
  ).toBe("b\n[null, null, null]\n");
});

test("selectedItem read alone sees the user's pick", async () => {
  expect(
    await run(`${FAKE_LIST}
var items = Signal.new(["a", "b"])
var list = FakeList.new("l6")
Signal.rows_(list, items) {|item| Thing_.new(item) }
list.userPicks(1)
System.print(Signal.pick_(list))
`),
  ).toBe("b\n");
});

test("a linked pick of the second of two equal items stays on it", async () => {
  expect(
    await run(`${FAKE_LIST}
var items = Signal.new(["Ada", "Ada"])
var list = FakeList.new("l7")
var picked = Signal.new(null)
Signal.rows_(list, items) {|item| Thing_.new(item) }
Signal.pickLink_(list, picked)
list.userPicks(1)
System.print([picked.value, list.selectedIndex])
// A change that keeps both rows keeps the pick on the second.
items.set(["Ada", "Ada", "Bo"])
System.print([picked.value, list.selectedIndex])
items.set(["Zed", "Ada", "Ada", "Bo"])
System.print([picked.value, list.selectedIndex])
`),
  ).toBe("[Ada, 1]\n[Ada, 1]\n[Ada, 2]\n");
});

test("a render that fails is reported at its own line", async () => {
  vm = await createTestVM({ stdlib: true });
  await vm.interpret(`import "std/signal" for Signal, Computed
${FAKE_LIST}
var items = Signal.new(["ok"])
var list = FakeList.new("l8")
list.deferred
Signal.rows_(list, items) {|item|
  if (item == "bad") Fiber.abort("no row for %(item)")
  return Thing_.new(item)
}
items.set(["ok", "bad"])
list.realize()
`);
  const errors = vm.errors();
  expect(errors.some((e) => e.message.includes("no row for bad"))).toBe(true);
  // The trace names the render block's line in the program, not std/signal.
  const lines = FAKE_LIST.split("\n").length;
  const renderLine = 1 + lines + 4 + 1;
  expect(errors.some((e) => e.type === 2 && e.module === "main" && e.line === renderLine)).toBe(
    true,
  );
  // The next build starts from a clean tracking state.
  vm.reset();
  await vm.interpret(`items.set(["ok", "fine"])
list.realize()
System.print(list.rows.count)`);
  expect(vm.errors()).toEqual([]);
  expect(vm.output()).toBe("2\n");
});

test("two live rows of one item each keep their own scope and place", async () => {
  expect(
    await run(`${FAKE_LIST}
var items = Signal.new(["a", "b"])
var list = FakeList.new("l9")
var ended = []
var places = []
Signal.rows_(list, items) {|item|
  var at = Signal.rowIndex_
  Signal.onCleanup { ended.add(item) }
  places.add(at)
  return Thing_.new(item)
}
var extra = list.extraRow(1)
System.print(extra.kids.map {|k| k.name }.toList)
// Both rows of "b" follow it when it moves.
items.set(["z", "a", "b"])
System.print(places.map {|c| c.value }.toList)
list.dropExtra(2, extra)
System.print(ended)
// The first row of "b" is still live: it ends when "b" leaves.
items.set(["z", "a"])
System.print(ended)
`),
  ).toBe("[b]\n[1, 2, 2, 0]\n[b]\n[b, b]\n");
});

test("a list's rows_ state goes with the scope that made it", async () => {
  expect(
    await run(`${FAKE_LIST}
var before = Signal.rowsCount_
var items = Signal.new(["a", "b"])
var stops = []
for (i in 1..20) {
  stops.add(Signal.root {|dispose|
    Signal.rows_(FakeList.new("n%(i)"), items) {|item| Thing_.new(item) }
    return dispose
  })
}
System.print(Signal.rowsCount_ - before)
for (stop in stops) stop.call()
System.print(Signal.rowsCount_ - before)
`),
  ).toBe("20\n0\n");
});

test("parity: every export of sdk/std/signal.ts has its Wren spelling", () => {
  const root = join(import.meta.dir, "../..");
  const file = join(root, "sdk/std/signal.ts");
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const exported: string[] = [];
  for (const st of sf.statements) {
    const exp = ts.getCombinedModifierFlags(st as ts.Declaration) & ts.ModifierFlags.Export;
    if (!exp) continue;
    if (ts.isFunctionDeclaration(st) && st.name) exported.push(st.name.text);
    if (ts.isInterfaceDeclaration(st))
      for (const m of st.members) if (m.name) exported.push(`${st.name.text}.${m.name.getText()}`);
  }
  // TypeScript → Wren (HAND_WRITTEN_TWINS, which Help's reference joins
  // by). A new TS export fails here until its Wren spelling exists and is
  // listed.
  const twin = requireFixture(
    HAND_WRITTEN_TWINS.find((t) => t.file === "sdk/std/signal.ts"),
    'signal-vm.test.ts:248: expected HAND_WRITTEN_TWINS.find((t) => t.file === "sdk/std/signal.ts")',
  );
  const listed = new Set(twin.members.map((m) => m.ts));
  expect(exported.filter((e) => !listed.has(e))).toEqual([]);
  const classes = parseWrenClasses(readFileSync(join(root, "sdk/std/signal.wren"), "utf8"));
  const missing = twin.members.filter(
    (m) =>
      !classes
        .find((c) => c.name === m.wrenClass)
        ?.members.some((x) => x.signature === m.signature),
  );
  expect(missing).toEqual([]);
  const computed = requireFixture(
    classes.find((c) => c.name === "Computed"),
    'signal-vm.test.ts:259: expected classes.find((c) => c.name === "Computed")',
  );
  // A computed reads like a signal.
  expect(computed.members.map((m) => m.signature)).toContain("get");
});
