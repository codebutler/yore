// Toolkit widgets from Wren, end to end on the real VM (plan
// 2026-09-25-wrench-g1.md § 1): a script constructs widgets with `new`,
// chains their fluent setters, reads and writes their reader-backed
// properties, nests them with `children`, and gets their events as blocks —
// all through the GENERATED bindings (sdk/wren/generated/gui/toolkit), with
// no widget-specific host code. The test's own `Probe` service hands a
// widget back to the host so it can mount it and play a user's input.

import { afterEach, expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../gui/widget-kernel.ts";
import { defineService, implement, method } from "./bindings/define.ts";
import { t } from "./bindings/types.ts";
import { Widget as WidgetDesc } from "./generated/gui/toolkit/index.ts";
import { wrapWidget } from "./generated/gui/toolkit/host.ts";
import { createTestVM, tick, type TestVM } from "./test-vm.ts";

const Probe = defineService("Probe", {
  description: "Test hooks.",
  methods: {
    keep: method({ widget: t.handle(WidgetDesc) }, t.void, "Hands a widget to the test."),
  },
});

let kept: WidgetNode[] = [];
let vm: TestVM | null = null;
afterEach(() => {
  vm?.dispose();
  vm = null;
  kept = [];
});

async function boot(): Promise<TestVM> {
  vm = await createTestVM({
    stdlib: true,
    library: "",
    hosts: {
      bindings: [
        implement(Probe, {
          keep: ({ widget }) => {
            kept.push(wrapWidget.unwrap(widget));
          },
        }),
      ],
      classes: [],
    },
  });
  await vm.interpret(`class Probe {
  static keep(w) { Host.callJSON("probe.keep", {"widget": Refs_.ref(w)}) }
}`);
  return vm;
}

const run = async (source: string) => {
  const v = vm!;
  v.reset();
  const rc = await v.interpret(source);
  const errors = v.errors().map((e) => `${e.line}: ${e.message}`);
  return { rc, out: v.output(), errors };
};

test("construct, chain, read and write a widget's properties", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Button, Checkbox, Slider, Label
var b = Button.new("Go").tooltip("Starts it").disabled(true)
System.print(b.text)
System.print(b.disabled)
b.text = "Stop"
b.disabled = false
System.print("%(b.text) %(b.disabled)")
var c = Checkbox.new("Tick me", true)
System.print(c.checked)
c.checked = false
System.print(c.checked)
var s = Slider.new(5, 0, 10, 1)
s.value = 7
System.print(s.value)
System.print(Label.new("hi").text)
`);
  expect(r.errors).toEqual([]);
  expect(r.out).toBe("Go\ntrue\nStop false\ntrue\nfalse\n7\nhi\n");
});

test("children build a tree; one host object is one Wren object", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Column, Row, Label, Button
var ok = Button.new("OK")
var col = Column.new().gap(6).padding(8).children([
  Label.new("Title"),
  Row.new().children([ok, Button.new("Cancel")])
])
Probe.keep(col)
Probe.keep(ok)
System.print(col is Column)
`);
  expect(r.errors).toEqual([]);
  expect(r.out).toBe("true\n");
  const [col, ok] = kept;
  expect(col!.state.layout.gap).toBe(6);
  expect(col!.childNodes.length).toBe(2);
  expect(col!.childNodes[1]!.childNodes[0]).toBe(ok!);
});

test("an event reaches its block with its sample; hooks are wired lazily", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Button
var b = Button.new("Go")
Probe.keep(b)
b.onClick {|e| System.print("clicked at %(e.x),%(e.y) shift=%(e.shift)") }
`);
  expect(r.errors).toEqual([]);
  const b = kept[0]!;
  const renderer = new RecordingRenderer();
  b.mount(renderer, "root");
  renderer.emit({
    type: "press",
    id: b.id,
    button: 0,
    clientX: 15,
    clientY: 25,
    clickCount: 1,
    bounds: { left: 10, top: 20, right: 40, bottom: 50, width: 30, height: 30 },
    modifiers: { shift: true, alt: false, ctrl: false, meta: false },
  });
  await tick();
  await tick();
  expect(vm!.output()).toContain("clicked at 15,25 shift=true");
});
