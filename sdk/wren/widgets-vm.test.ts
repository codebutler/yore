import { required as requireFixture } from "../std/testing/required.ts";
// Toolkit widgets from Wren, end to end on the real VM (plan
// 2026-09-25-wrench-g1.md § 1): a script constructs widgets with `new`,
// chains their fluent setters, reads and writes their reader-backed
// properties, nests them with `children`, and gets their events as blocks —
// all through the GENERATED bindings (sdk/wren/generated/gui/toolkit), with
// no widget-specific host code. The test's own `Probe` service hands a
// widget back to the host so it can mount it and play a user's input.

import { afterEach, expect, test } from "bun:test";
import { widgetKernel } from "../gui/internal/widget-kernel-access.ts";
import { Text } from "../gui/internal/widgets/text.ts";
import { Input } from "../gui/internal/widgets/input.ts";
import { RecordingRenderer, type WidgetNode } from "../gui/widget-kernel.ts";
import type { RenderCommand, RenderResult } from "../platform/renderer/types.ts";
import { defineService, implement, method } from "./bindings/define.ts";
import type { HostBindings } from "./bindings/dispatch.ts";
import { t } from "./bindings/types.ts";
import { Widget as WidgetDesc } from "./generated/gui/toolkit/index.ts";
import { wrapWidget } from "./generated/gui/toolkit/host.ts";
import { createTestVM, tick, type TestVM } from "./test-vm.ts";

const Probe = defineService("Probe", {
  description: "Test hooks.",
  methods: {
    keep: method({ widget: t.handle(WidgetDesc) }, t.void, "Hands a widget to the test."),
    wait: method({}, t.string, "Parks the fiber until the test answers."),
    seen: method(
      { widget: t.handle(WidgetDesc) },
      t.string,
      "The widget's text as the host has it.",
    ),
  },
});
let answer: ((value: string) => void) | null = null;
const currentAnswer = (): ((value: string) => void) | null => answer;

function textOf(node: WidgetNode): string {
  if (!(node instanceof Text)) throw new Error("Probe did not retain the Wren Text");
  return node.getText();
}

let kept: WidgetNode[] = [];
let vm: TestVM | null = null;
afterEach(async () => {
  await vm?.dispose();
  vm = null;
  kept = [];
});

async function boot(
  thread: "main" | "worker" = "main",
  callerSignal?: AbortSignal,
): Promise<TestVM> {
  vm = await createTestVM({
    thread,
    stdlib: true,
    library: "",
    hosts: {
      bindings: [
        implement(Probe, {
          keep: ({ widget }) => {
            kept.push(wrapWidget.unwrap(widget));
          },
          wait: () => new Promise<string>((resolve) => (answer = resolve)),
          seen: ({ widget }) => textOf(wrapWidget.unwrap(widget)),
        }),
      ],
      classes: [],
      ...(callerSignal ? { caller: () => ({ signal: callerSignal }) } : {}),
    },
  });
  await vm.interpret(`class Probe {
  static keep(w) { Host.callJSON("probe.keep", {"widget": Refs_.ref(w)}) }
  static wait() { Host.callJSON("probe.wait", {}) }
  static seen(w) { Host.callJSON("probe.seen", {"widget": Refs_.ref(w)}) }
}`);
  return vm;
}

const run = async (source: string) => {
  const v = requireFixture(vm, "widgets-vm.test.ts:72: expected vm");
  v.reset();
  const rc = await v.interpret(source);
  const errors = v.errors().map((e) => `${String(e.line)}: ${e.message}`);
  return { rc, out: v.output(), errors };
};

async function until(ready: () => boolean): Promise<void> {
  const deadline = performance.now() + 2000;
  while (!ready() && performance.now() < deadline) await tick();
}

test("construct, chain, read and write a widget's properties", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Button, Checkbox, Text
import "gui/values" for Slider
var b = Button.new("Go").tooltip("Starts it").enabled(false).tag("go")
System.print(b.text)
System.print(b.enabled)
b.text = "Stop"
b.enabled = true
System.print("%(b.text) %(b.enabled) %(b.tag)")
var c = Checkbox.new("Tick me", true)
System.print(c.checked)
c.checked = false
System.print(c.checked)
var s = Slider.new(5, 0, 10, 1)
s.value = 7
System.print(s.value)
System.print(Text.new("hi").text)
`);
  expect(r.errors).toEqual([]);
  expect(r.out).toBe("Go\nfalse\nStop true go\ntrue\nfalse\n7\nhi\n");
});

test("children build a tree; one host object is one Wren object", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Box, Text, Button
var ok = Button.new("OK")
var col = Box.new().flow("column").gap(6).padding(8).children([
  Text.new("Title"),
  Box.new().flow("row").children([ok, Button.new("Cancel")])
])
Probe.keep(col)
Probe.keep(ok)
System.print(col is Box)
`);
  expect(r.errors).toEqual([]);
  expect(r.out).toBe("true\n");
  const [col, ok] = kept;
  expect(widgetKernel(col).state.layout.gap).toBe(6);
  expect(col.childNodes.length).toBe(2);
  expect(col.childNodes[1].childNodes[0]).toBe(ok);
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
  const b = kept[0];
  const renderer = new RecordingRenderer();
  widgetKernel(b).mount(renderer, "root");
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
  expect(requireFixture(vm, "widgets-vm.test.ts:153: expected vm").output()).toContain(
    "clicked at 15,25 shift=true",
  );
});

test("a property given a reactive value binds it; link writes a cell back; a flush is one batch", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Text, Checkbox
import "std/signal" for Signal
var n = Signal.new(1)
var label = Text.new()
label.text = Signal.computed { "%(n.value) left" }
var done = Signal.new(false)
var box = Checkbox.new("Done").linkChecked(done)
Probe.keep(label)
Probe.keep(box)
n.value = 3
done.value = true
System.print(label.text)
System.print(box.checked)
var f = Fiber.new { Checkbox.new("x").linkChecked(Signal.computed { true }) }
f.try()
System.print(f.error)
`);
  expect(r.errors).toEqual([]);
  expect(r.out).toBe(
    "3 left\ntrue\nlink takes a Signal (a cell that can be set); a Computed or a Fn cannot be written back.\n",
  );
  const [label, box] = kept;
  expect(textOf(label)).toBe("3 left");
  // The user clicks the box: its activation unticks it and fires Change,
  // and the cell hears the new value through the link.
  const renderer = new RecordingRenderer();
  widgetKernel(box).mount(renderer, "root");
  const inputs = requireFixture(
    renderer.mounts.at(-1),
    "widgets-vm.test.ts:186: expected renderer.mounts.at(-1)",
  ).inputs;
  const operation = inputs.beginCheckOperation(box.id, "pointer");
  const sample = {
    pointerId: 1,
    pointerType: "mouse" as const,
    button: 0,
    buttons: 1,
    clientX: 1,
    clientY: 1,
    pressure: 0.5,
    width: 1,
    height: 1,
    tiltX: 0,
    tiltY: 0,
    twist: 0,
    movementX: 0,
    movementY: 0,
    primary: true,
    bounds: { left: 0, top: 0, right: 8, bottom: 8, width: 8, height: 8 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  };
  for (const phase of ["down", "up"] as const)
    inputs.check({
      type: "check-pointer",
      id: box.id,
      operation,
      phase,
      inside: true,
      sample: phase === "up" ? { ...sample, buttons: 0, pressure: 0 } : sample,
    });
  for (let i = 0; i < 8; i++) await tick();
  expect((box as unknown as { isChecked(): boolean }).isChecked()).toBe(false);
  const after = await run(`System.print(done.value)`);
  expect(after.out).toBe("false\n");
});

test("bind<Prop>(signal) and each(signal) follow std/signal values", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Box, Text, Button
import "std/signal" for Signal
var todos = Signal.new(["milk"])
var left = Signal.computed { "%(todos.value.count) left" }
var status = Text.new().bindText(left)
var list = Box.new().flow("column").each(todos) {|t| Text.new(t) }
var go = Button.new("Go").bindEnabled(Signal.computed { todos.value.count <= 2 })
Probe.keep(status)
Probe.keep(list)
Probe.keep(go)
todos.value = todos.value + ["eggs", "bread"]
System.print(status.text)
`);
  expect(r.errors).toEqual([]);
  expect(r.out).toBe("3 left\n");
  const [status, list, go] = kept;
  expect(textOf(status)).toBe("3 left");
  expect(list.childNodes.map((c) => textOf(c))).toEqual(["milk", "eggs", "bread"]);
  expect((go as unknown as { isEnabled(): boolean }).isEnabled()).toBe(false);
  const first = list.childNodes[0];
  await run(`todos.value = todos.value[1..-1]`);
  expect(list.childNodes.length).toBe(2);
  expect(first.lifecycle).toBe("disposed");
});

test("a computed that reads a widget's property follows the user's input", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Text
import "gui/values" for Slider
import "std/signal" for Signal
var s = Slider.new(5, 0, 10, 1)
var shown = Text.new().bindText(Signal.computed { "at %(s.value)" })
s.onInput {|e| System.print("input %(e.value)") }
Probe.keep(s)
Probe.keep(shown)
System.print(shown.text)
`);
  expect(r.errors).toEqual([]);
  expect(r.out).toBe("at 5\n");
  const [s, shown] = kept;
  const renderer = new RecordingRenderer();
  widgetKernel(s).mount(renderer, null);
  // The user drags the thumb to 8 (the native slider path).
  const inputs = requireFixture(
    renderer.mounts.at(-1),
    "widgets-vm.test.ts:273: expected renderer.mounts.at(-1)",
  ).inputs;
  const operation = inputs.beginSliderOperation(s.id, "assistive");
  inputs.slider({
    type: "slider-native-input",
    id: s.id,
    operation,
    cause: "assistive",
    observedValue: "8",
  });
  for (let i = 0; i < 10; i++) await tick();
  expect(requireFixture(vm, "widgets-vm.test.ts:283: expected vm").errors()).toEqual([]);
  expect(requireFixture(vm, "widgets-vm.test.ts:284: expected vm").output()).toContain("input 8");
  expect(textOf(shown)).toBe("at 8");
});

test("a block that comes due while the script waits in a host call runs then", async () => {
  await boot();
  const v = requireFixture(vm, "widgets-vm.test.ts:290: expected vm");
  v.reset();
  const done = v.interpret(`
import "gui/toolkit" for Button
var b = Button.new("Go")
b.onClick {|e| System.print("clicked while waiting") }
Probe.keep(b)
System.print("answer: %(Probe.wait())")
`);
  for (let i = 0; i < 20 && !kept.length; i++) await tick();
  const b = kept[0];
  const renderer = new RecordingRenderer();
  widgetKernel(b).mount(renderer, "root");
  renderer.emit({
    type: "press",
    id: b.id,
    button: 0,
    clientX: 1,
    clientY: 1,
    clickCount: 1,
    bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  for (let i = 0; i < 20 && !v.output().includes("clicked"); i++) await tick();
  // The click ran while Probe.wait() was still pending.
  expect(v.output()).toBe("clicked while waiting\n");
  requireFixture(currentAnswer(), "widgets-vm.test.ts:317: expected answer")("yes");
  await done;
  expect(v.errors()).toEqual([]);
  expect(v.output()).toBe("clicked while waiting\nanswer: yes\n");
});

test("an embedder's parked call answers early with its blocks, one per wait, never into a nested call", async () => {
  // A raw host method parks with the bindings; the embedder fires ordinary
  // blocks, and a block due for the outer wait stays with that wait.
  const queue = ["nest", "b"];
  const deliveries: Promise<void>[] = [];
  answer = null;
  let block = 0;
  let settle!: (value: string) => void;
  let bindings: HostBindings | null = null;
  const currentBindings = (): HostBindings | null => bindings;
  vm = await createTestVM({
    stdlib: true,
    library: "",
    methods: {
      "park.register": (arg: string) => {
        block = JSON.parse(arg) as number;
        return "null";
      },
      "park.wait": () => {
        const finished = new Promise<string>((resolve) => (settle = resolve));
        return requireFixture(currentBindings(), "widgets-vm.test.ts:340: expected bindings").park(
          finished,
          () => {
            const next = queue.shift();
            if (next)
              deliveries.push(
                requireFixture(currentBindings(), "widgets-vm.test.ts:342: expected bindings").fire(
                  block,
                  [next],
                ),
              );
          },
        );
      },
      // A block settles the call it runs in (a dialog closed by its own OK).
      "park.finish": () => {
        settle('"done"');
        return "null";
      },
    },
    hosts: {
      bindings: [
        implement(Probe, {
          keep: () => {},
          wait: () => new Promise<string>((resolve) => (answer = resolve)),
          seen: ({ widget }) => textOf(wrapWidget.unwrap(widget)),
        }),
      ],
      classes: [],
      onBindings: (made) => (bindings = made),
    },
  });
  await vm.interpret(`class Probe {
  static wait() { Host.callJSON("probe.wait", {}) }
  static seen(w) { Host.callJSON("probe.seen", {"widget": Refs_.ref(w)}) }
}`);
  const v = vm;
  v.reset();
  const done = v.interpret(`
var id = Callbacks_.add(Fn.new {|x|
  System.print("ran %(x)")
  if (x == "nest") System.print("inner %(Probe.wait())")
  if (x == "b") Host.callJSON("park.finish", null)
}, null)
Host.callJSON("park.register", id)
System.print("result %(Callbacks_.resume_(Host.callJSON("park.wait", null)))")
`);
  for (let i = 0; i < 40 && !currentAnswer(); i++) await tick();
  expect(v.output()).toBe("ran nest\n");
  // Its next block is fired when the outer call starts waiting again.
  requireFixture(currentAnswer(), "widgets-vm.test.ts:382: expected answer")("x");
  expect(await done).toBe(0);
  await Promise.all(deliveries);
  expect(v.errors()).toEqual([]);
  expect(v.output()).toBe("ran nest\ninner x\nran b\nresult done\n");
});

/** A mouse move over `b` to (x, 1). */
function move(renderer: RecordingRenderer, b: WidgetNode, x: number): void {
  renderer.emit({
    type: "pointer",
    id: b.id,
    phase: "move",
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: 0,
    clientX: x,
    clientY: 1,
    movementX: 1,
    movementY: 0,
    pressure: 0,
    bounds: { left: 0, top: 0, right: 100, bottom: 10, width: 100, height: 10 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
}

test("a flood of MouseMove while its block's interpret is queued runs the first and the newest", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Box
var b = Box.new()
Probe.keep(b)
b.onMouseMove {|e| System.print("move %(e.x)") }
b.onMouseDown {|e| System.print("down %(e.x)") }
`);
  expect(r.errors).toEqual([]);
  requireFixture(vm, "widgets-vm.test.ts:418: expected vm").reset();
  const b = kept[0];
  const renderer = new RecordingRenderer();
  widgetKernel(b).mount(renderer, "root");
  // Six reports in one turn: the first is queued, the rest wait for it and
  // merge, so the newest runs once after it.
  for (let x = 1; x <= 6; x++) move(renderer, b, x);
  for (
    let i = 0;
    i < 20 &&
    !requireFixture(vm, "widgets-vm.test.ts:425: expected vm").output().includes("move 6");
    i++
  )
    await tick();
  expect(requireFixture(vm, "widgets-vm.test.ts:426: expected vm").errors()).toEqual([]);
  expect(requireFixture(vm, "widgets-vm.test.ts:427: expected vm").output()).toBe(
    "move 1\nmove 6\n",
  );
});

test("another block's call queued during a burst runs after the moves before it", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Box
var b = Box.new()
Probe.keep(b)
b.onMouseMove {|e| System.print("move %(e.x)") }
b.onMouseDown {|e| System.print("down %(e.x)") }
`);
  expect(r.errors).toEqual([]);
  requireFixture(vm, "widgets-vm.test.ts:440: expected vm").reset();
  const b = kept[0];
  const renderer = new RecordingRenderer();
  widgetKernel(b).mount(renderer, "root");
  for (let x = 1; x <= 3; x++) move(renderer, b, x);
  renderer.emit({
    type: "pointer",
    id: b.id,
    phase: "down",
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: 1,
    clientX: 3,
    clientY: 1,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds: { left: 0, top: 0, right: 100, bottom: 10, width: 100, height: 10 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  for (let x = 4; x <= 6; x++) move(renderer, b, x);
  for (
    let i = 0;
    i < 20 &&
    !requireFixture(vm, "widgets-vm.test.ts:463: expected vm").output().includes("move 6");
    i++
  )
    await tick();
  expect(requireFixture(vm, "widgets-vm.test.ts:464: expected vm").errors()).toEqual([]);
  // The moves before the press run before it (merged into the newest);
  // those after it run after it, merged the same way.
  expect(requireFixture(vm, "widgets-vm.test.ts:467: expected vm").output()).toBe(
    "move 1\nmove 3\ndown 3\nmove 6\n",
  );
});

test("another block's call parked during a burst stays between the moves", async () => {
  await boot();
  const v = requireFixture(vm, "widgets-vm.test.ts:472: expected vm");
  v.reset();
  const done = v.interpret(`
import "gui/toolkit" for Box
var b = Box.new()
b.onMouseMove {|e| System.print("move %(e.x)") }
b.onMouseDown {|e| System.print("down %(e.x)") }
Probe.keep(b)
System.print("answer: %(Probe.wait())")
`);
  for (let i = 0; i < 20 && !kept.length; i++) await tick();
  const b = kept[0];
  const renderer = new RecordingRenderer();
  widgetKernel(b).mount(renderer, "root");
  for (let x = 1; x <= 3; x++) move(renderer, b, x);
  renderer.emit({
    type: "pointer",
    id: b.id,
    phase: "down",
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: 1,
    clientX: 3,
    clientY: 1,
    movementX: 0,
    movementY: 0,
    pressure: 0.5,
    bounds: { left: 0, top: 0, right: 100, bottom: 10, width: 100, height: 10 },
    modifiers: { shift: false, alt: false, ctrl: false, meta: false },
  });
  for (let x = 4; x <= 6; x++) move(renderer, b, x);
  for (let i = 0; i < 20 && !v.output().includes("move 6"); i++) await tick();
  expect(v.output()).toBe("move 1\nmove 3\ndown 3\nmove 6\n");
  requireFixture(currentAnswer(), "widgets-vm.test.ts:508: expected answer")("yes");
  await done;
  expect(v.errors()).toEqual([]);
  expect(v.output()).toBe("move 1\nmove 3\ndown 3\nmove 6\nanswer: yes\n");
});

test("a flood of MouseMove while the script waits in a host call runs once more, with the newest", async () => {
  await boot();
  const v = requireFixture(vm, "widgets-vm.test.ts:515: expected vm");
  v.reset();
  const done = v.interpret(`
import "gui/toolkit" for Box
var b = Box.new()
b.onMouseMove {|e| System.print("move %(e.x)") }
Probe.keep(b)
System.print("answer: %(Probe.wait())")
`);
  for (let i = 0; i < 20 && !kept.length; i++) await tick();
  const b = kept[0];
  const renderer = new RecordingRenderer();
  widgetKernel(b).mount(renderer, "root");
  // The first answers the wait early; those after it merge into one call
  // due on the next wait.
  for (let x = 1; x <= 6; x++) move(renderer, b, x);
  for (let i = 0; i < 20 && !v.output().includes("move 6"); i++) await tick();
  expect(v.output()).toBe("move 1\nmove 6\n");
  requireFixture(currentAnswer(), "widgets-vm.test.ts:534: expected answer")("yes");
  await done;
  expect(v.errors()).toEqual([]);
  expect(v.output()).toBe("move 1\nmove 6\nanswer: yes\n");
});

test("a bubbling Resize merges per widget, never one widget's size into another's", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Box
var inner = Box.new()
var outer = Box.new().child(inner)
Probe.keep(outer)
Probe.keep(inner)
outer.onResize {|e| System.print("%(e.id == inner.id ? "inner" : "outer") %(e.width)") }
`);
  expect(r.errors).toEqual([]);
  requireFixture(vm, "widgets-vm.test.ts:550: expected vm").reset();
  const [outer, inner] = kept as [WidgetNode, WidgetNode];
  const renderer = new RecordingRenderer();
  widgetKernel(outer).mount(renderer, "root");
  const resize = (w: WidgetNode, width: number) =>
    renderer.emit({ type: "resize", id: w.id, width, height: 10 });
  resize(outer, 100);
  resize(inner, 10);
  resize(outer, 200);
  resize(inner, 20);
  resize(outer, 300);
  for (
    let i = 0;
    i < 20 &&
    !requireFixture(vm, "widgets-vm.test.ts:561: expected vm").output().includes("outer 300");
    i++
  )
    await tick();
  expect(requireFixture(vm, "widgets-vm.test.ts:562: expected vm").errors()).toEqual([]);
  expect(requireFixture(vm, "widgets-vm.test.ts:563: expected vm").output()).toBe(
    "outer 100\ninner 20\nouter 300\n",
  );
});

test("an event's preventDefault() from Wren is recorded on the sample", async () => {
  await boot();
  const r = await run(`
import "gui/toolkit" for Box
var box = Box.new()
Probe.keep(box)
box.onKeyDown {|e|
  System.print("%(e.key) ctrl=%(e.ctrl) before=%(e.preventDefaultCalled_)")
  e.preventDefault()
  System.print("after=%(e.preventDefaultCalled_) consumed=%(e.consumeCalled_)")
}
`);
  expect(r.errors).toEqual([]);
  const box = kept[0];
  const renderer = new RecordingRenderer();
  widgetKernel(box).mount(renderer, "root");
  renderer.emit({
    type: "key",
    id: box.id,
    kind: "down",
    key: "s",
    code: "KeyS",
    repeat: false,
    composing: false,
    modifiers: { shift: false, alt: false, ctrl: true, meta: false },
  });
  for (
    let i = 0;
    i < 10 && !requireFixture(vm, "widgets-vm.test.ts:592: expected vm").output().includes("after");
    i++
  )
    await tick();
  expect(requireFixture(vm, "widgets-vm.test.ts:593: expected vm").errors()).toEqual([]);
  expect(requireFixture(vm, "widgets-vm.test.ts:594: expected vm").output()).toContain(
    "s ctrl=true before=false\nafter=true consumed=false",
  );
});

for (const thread of ["main", "worker"] as const)
  test(`a Wren input KeyDown can prevent a typed digit (${thread})`, async () => {
    await boot(thread);
    const r = await run(`
import "gui/toolkit" for Input
var field = Input.new()
Probe.keep(field)
field.onKeyDown {|e|
  System.print(e.toString)
  System.print(e == e)
  if (e.key == "1") e.preventDefault()
}
`);
    expect(r.errors).toEqual([]);
    const field = kept.at(0);
    if (!(field instanceof Input)) throw new Error("Probe did not retain the Wren Input");
    const renderer = new (class extends RecordingRenderer {
      override command(
        tree: Parameters<RecordingRenderer["command"]>[0],
        command: RenderCommand,
      ): RenderResult {
        if (command.type === "read-text-selection")
          return { type: "text-selection", selection: null };
        return super.command(tree, command);
      }
    })();
    renderer.focusOutcome = "confirmed";
    const mounted = widgetKernel(field).mount(renderer, "root");
    mounted.selectInputLead(true);
    const inputs = renderer.mounts[0].inputs;
    inputs.observeFocus({ id: field.id, focused: true });
    for (const key of ["a", "1", "b"]) {
      inputs.key({
        kind: "down",
        key,
        code: `Key${key.toUpperCase()}`,
        keyCode: key.charCodeAt(0),
        location: 0,
        repeat: false,
        composing: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: true,
        preventDefault() {},
        consume() {},
      });
    }
    await until(() => field.getValue() === "ab");
    expect(requireFixture(vm, "widgets-vm.test.ts:646: expected vm").errors()).toEqual([]);
    expect(field.getValue()).toBe("ab");
    expect(requireFixture(vm, "widgets-vm.test.ts:648: expected vm").output()).not.toContain(
      "__answer",
    );
    expect(requireFixture(vm, "widgets-vm.test.ts:649: expected vm").output()).toContain("true");
  });

test("a constructor's left-out nullable parameter is its default", async () => {
  // `Icon.new()` is `new Icon()`: its default icon, as a form's emitted
  // Icon (control-source.ts) is the designer's.
  await boot();
  const r = await run(`
import "gui/pictures" for Icon
System.print(Icon.new().getName())
System.print(Icon.new("heart").getName())
`);
  expect(r.errors).toEqual([]);
  expect(r.out).toBe("star\nheart\n");
});

for (const thread of ["main", "worker"] as const)
  test(`a waited call inside a flush sees the posts made before it (${thread} VM)`, async () => {
    // A Repeater row is made, set up and put in its shown list inside one
    // flush (its each): the list's waited call must find the row set up.
    await boot(thread);
    const r = await run(`
import "gui/toolkit" for Text
import "std/signal" for Signal
var go = Signal.new(false)
Signal.effect {
  if (go.value) {
    var label = Text.new()
    label.text("set up")
    System.print(Probe.seen(label))
  }
}
go.value = true
`);
    expect(r.errors).toEqual([]);
    expect(r.out).toBe("set up\n");
  });

test("a reactive flush can prevent the held key before its answer", async () => {
  await boot("worker");
  const r = await run(`
import "gui/toolkit" for Input
import "std/signal" for Signal
var pending = Signal.new(null)
Signal.effect {
  if (pending.value != null) {
    pending.value.preventDefault()
    System.print("reactive prevented")
  }
}
var field = Input.new()
Probe.keep(field)
field.onKeyDown {|e| pending.value = e }
`);
  expect(r.errors).toEqual([]);
  const field = kept.at(0);
  if (!(field instanceof Input)) throw new Error("Probe did not retain the Wren Input");
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(field).mount(renderer, "root");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: field.id, focused: true });
  inputs.key({
    kind: "down",
    key: "a",
    code: "KeyA",
    keyCode: 65,
    location: 0,
    repeat: false,
    composing: false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: true,
    preventDefault() {},
    consume() {},
  });
  await until(() =>
    requireFixture(vm, "widgets-vm.test.ts:726: expected vm")
      .output()
      .includes("reactive prevented"),
  );
  expect(requireFixture(vm, "widgets-vm.test.ts:727: expected vm").output()).toContain(
    "reactive prevented",
  );
  expect(requireFixture(vm, "widgets-vm.test.ts:728: expected vm").errors()).toEqual([]);
  expect(field.getValue()).toBe("");
  mounted.dispose();
});

test("a throwing key block releases its held default when the VM resets", async () => {
  await boot("worker");
  const r = await run(`
import "gui/toolkit" for Input
var field = Input.new()
Probe.keep(field)
field.onKeyDown {|e| Fiber.abort("key failed") }
`);
  expect(r.errors).toEqual([]);
  const field = kept.at(0);
  if (!(field instanceof Input)) throw new Error("Probe did not retain the Wren Input");
  const renderer = new (class extends RecordingRenderer {
    override command(
      tree: Parameters<RecordingRenderer["command"]>[0],
      command: RenderCommand,
    ): RenderResult {
      if (command.type === "read-text-selection")
        return { type: "text-selection", selection: null };
      return super.command(tree, command);
    }
  })();
  const mounted = widgetKernel(field).mount(renderer, "root");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: field.id, focused: true });
  expect(
    inputs.key({
      kind: "down",
      key: "a",
      code: "KeyA",
      keyCode: 65,
      location: 0,
      repeat: false,
      composing: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: true,
      preventDefault() {},
      consume() {},
    }),
  ).toHaveProperty("held", true);
  await until(() =>
    requireFixture(vm, "widgets-vm.test.ts:775: expected vm")
      .errors()
      .some((error) => error.message.includes("key failed")),
  );
  expect(
    requireFixture(vm, "widgets-vm.test.ts:776: expected vm")
      .errors()
      .some((error) => error.message.includes("key failed")),
  ).toBe(true);
  await requireFixture(vm, "widgets-vm.test.ts:777: expected vm").interpret(
    'System.print("next call")',
    { library: true },
  );
  await until(() => field.getValue() === "a");
  expect(field.getValue()).toBe("a");
  mounted.dispose();
});

test("an ended worker block lets its key use the native default", async () => {
  const lifetime = new AbortController();
  await boot("worker", lifetime.signal);
  const r = await run(`
import "gui/toolkit" for Input
var field = Input.new()
Probe.keep(field)
field.onKeyDown {|e| Probe.wait() }
`);
  expect(r.errors).toEqual([]);
  const field = kept.at(0);
  if (!(field instanceof Input)) throw new Error("Probe did not retain the Wren Input");
  const renderer = new (class extends RecordingRenderer {
    override command(
      tree: Parameters<RecordingRenderer["command"]>[0],
      command: RenderCommand,
    ): RenderResult {
      if (command.type === "read-text-selection")
        return { type: "text-selection", selection: null };
      return super.command(tree, command);
    }
  })();
  const mounted = widgetKernel(field).mount(renderer, "root");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: field.id, focused: true });
  lifetime.abort();
  expect(
    inputs.key({
      kind: "down",
      key: "a",
      code: "KeyA",
      keyCode: 65,
      location: 0,
      repeat: false,
      composing: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: true,
      preventDefault() {},
      consume() {},
    }),
  ).toMatchObject({ nativeDefault: "allow" });
  expect(requireFixture(vm, "widgets-vm.test.ts:827: expected vm").errors()).toEqual([]);
  mounted.dispose();
});

for (const thread of ["main", "worker"] as const)
  test(`a held Space activates a Wren button once (${thread})`, async () => {
    await boot(thread);
    const r = await run(`
import "gui/toolkit" for Button
var button = Button.new("Run")
Probe.keep(button)
button.onKeyDown {|e|
  if (e.key == " ") System.print("key")
}
button.onClick {|e| System.print("click") }
`);
    expect(r.errors).toEqual([]);
    const button = kept[0];
    const renderer = new RecordingRenderer();
    const mounted = widgetKernel(button).mount(renderer, "root");
    mounted.selectInputLead(true);
    const inputs = renderer.mounts[0].inputs;
    inputs.observeFocus({ id: button.id, focused: true });
    const send = (kind: "down" | "up") =>
      inputs.key({
        kind,
        key: " ",
        code: "Space",
        keyCode: 32,
        location: 0,
        repeat: false,
        composing: false,
        shift: false,
        alt: false,
        ctrl: false,
        meta: false,
        inText: false,
        preventDefault() {},
        consume() {},
      });
    expect(send("down")).toMatchObject({ held: true });
    send("up");
    await until(() =>
      requireFixture(vm, "widgets-vm.test.ts:869: expected vm").output().includes("click"),
    );
    expect(requireFixture(vm, "widgets-vm.test.ts:870: expected vm").errors()).toEqual([]);
    expect(
      requireFixture(vm, "widgets-vm.test.ts:872: expected vm")
        .output()
        .split("\n")
        .filter((line) => line === "click"),
    ).toHaveLength(1);
  });

test("thirty worker key blocks replay text in input order", async () => {
  await boot("worker");
  const r = await run(`
import "gui/toolkit" for Input
var field = Input.new()
Probe.keep(field)
field.onKeyDown {|e| e.key }
`);
  expect(r.errors).toEqual([]);
  const field = kept.at(0);
  if (!(field instanceof Input)) throw new Error("Probe did not retain the Wren Input");
  const renderer = new (class extends RecordingRenderer {
    override command(
      tree: Parameters<RecordingRenderer["command"]>[0],
      command: RenderCommand,
    ): RenderResult {
      if (command.type === "read-text-selection")
        return { type: "text-selection", selection: null };
      return super.command(tree, command);
    }
  })();
  renderer.focusOutcome = "confirmed";
  const mounted = widgetKernel(field).mount(renderer, "root");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: field.id, focused: true });
  const typed = "abcdefghijklmnopqrstuvwxyzabcd";
  for (const letter of typed)
    inputs.key({
      kind: "down",
      key: letter,
      code: `Key${letter.toUpperCase()}`,
      keyCode: letter.toUpperCase().charCodeAt(0),
      location: 0,
      repeat: false,
      composing: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: true,
      preventDefault() {},
      consume() {},
    });
  await until(() => field.getValue() === typed);
  expect(requireFixture(vm, "widgets-vm.test.ts:923: expected vm").errors()).toEqual([]);
  expect(field.getValue()).toBe(typed);
});

for (const thread of ["main", "worker"] as const)
  test(`a held key defaults when its Wren block first waits (${thread})`, async () => {
    await boot(thread);
    const r = await run(`
import "gui/toolkit" for Input
var field = Input.new()
Probe.keep(field)
field.onKeyDown {|e|
  Probe.wait()
  e.preventDefault()
}
`);
    expect(r.errors).toEqual([]);
    const field = kept.at(0);
    if (!(field instanceof Input)) throw new Error("Probe did not retain the Wren Input");
    const renderer = new (class extends RecordingRenderer {
      override command(
        tree: Parameters<RecordingRenderer["command"]>[0],
        command: RenderCommand,
      ): RenderResult {
        if (command.type === "read-text-selection")
          return { type: "text-selection", selection: null };
        return super.command(tree, command);
      }
    })();
    const mounted = widgetKernel(field).mount(renderer, "root");
    mounted.selectInputLead(true);
    renderer.mounts[0].inputs.observeFocus({ id: field.id, focused: true });
    renderer.mounts[0].inputs.key({
      kind: "down",
      key: "a",
      code: "KeyA",
      keyCode: 65,
      location: 0,
      repeat: false,
      composing: false,
      shift: false,
      alt: false,
      ctrl: false,
      meta: false,
      inText: true,
      preventDefault() {},
      consume() {},
    });
    await until(() => field.getValue() === "a");
    expect(field.getValue()).toBe("a");
    answer?.("done");
    await tick();
    expect(field.getValue()).toBe("a");
    expect(requireFixture(vm, "widgets-vm.test.ts:975: expected vm").errors()).toEqual([]);
  });
