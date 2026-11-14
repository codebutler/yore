import { valueText } from "./value-text.ts";
import { required as requireFixture } from "../std/testing/required.ts";
// A block runs as the caller that handed it over (#1977 step 2): the
// bindings record `BindContext.caller` when a block crosses to the host, and
// answer the block's own host calls with it while the block runner says the
// block runs. End to end on the real VM, through the generated toolkit.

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
    who: method({}, t.string, "The caller's name, as the host sees it."),
    wait: method({}, t.string, "Parks the fiber until the test answers."),
  },
});

/** Whose code runs now, as the embedder says (a Wrench form's name). */
let speaker = "program";
/** Each speaker's lifetime: a block it handed over ends with it. */
const lifetimes = new Map<string, AbortController>();
const lifetime = (name: string) => {
  let life = lifetimes.get(name);
  if (!life) lifetimes.set(name, (life = new AbortController()));
  return life;
};
let answer: ((value: string) => void) | null = null;
let kept: WidgetNode[] = [];
let vm: TestVM | null = null;

afterEach(async () => {
  await vm?.dispose();
  vm = null;
  kept = [];
  speaker = "program";
  lifetimes.clear();
  answer = null;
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
          // The caller's name rides its window slot, read when the call runs.
          who: (_args, caller) => valueText(caller.window ?? "none"),
          wait: () => new Promise<string>((resolve) => (answer = resolve)),
        }),
      ],
      classes: [],
      caller: () => {
        const name = speaker;
        return {
          get window() {
            return name as never;
          },
          signal: lifetime(name).signal,
        };
      },
    },
  });
  await vm.interpret(`class Probe {
  static keep(w) { Host.callJSON("probe.keep", {"widget": Refs_.ref(w)}) }
  static who() { Host.callJSON("probe.who", {}) }
  static wait() { Host.callJSON("probe.wait", {}) }
}`);
  return vm;
}

function click(b: WidgetNode): void {
  const renderer = new RecordingRenderer();
  b.mount(renderer, "root");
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
}

async function until(text: string): Promise<void> {
  for (
    let i = 0;
    i < 40 &&
    !requireFixture(vm, "block-caller-vm.test.ts:96: expected vm").output().includes(text);
    i++
  )
    await tick();
}

test("a block's host calls are the caller's that handed it over", async () => {
  const v = await boot();
  speaker = "Form1";
  await v.interpret(`
import "gui/toolkit" for Button
var b = Button.new("Go")
Probe.keep(b)
b.onClick {|e| System.print("block: %(Probe.who())") }
`);
  expect(v.errors()).toEqual([]);
  speaker = "Form2";
  click(kept[0]);
  await until("block:");
  await v.interpret(`System.print("script: %(Probe.who())")`);
  expect(v.errors()).toEqual([]);
  expect(v.output()).toBe("block: Form1\nscript: Form2\n");
});

test("a block answered early into another's parked call is its own caller, then the outer is again", async () => {
  const v = await boot();
  speaker = "Form1";
  await v.interpret(`
import "gui/toolkit" for Button
var a = Button.new("A")
Probe.keep(a)
a.onClick {|e|
  System.print("a before: %(Probe.who())")
  System.print("a waited: %(Probe.wait())")
  System.print("a after: %(Probe.who())")
}
`);
  speaker = "Form2";
  await v.interpret(`
var b = Button.new("B")
Probe.keep(b)
b.onClick {|e| System.print("b: %(Probe.who())") }
`);
  expect(v.errors()).toEqual([]);
  speaker = "program";
  click(kept[0]);
  for (let i = 0; i < 40 && !answer; i++) await tick();
  // A is parked in Probe.wait(): B's click is answered early into it.
  click(kept[1]);
  await until("b:");
  requireFixture(answer, "block-caller-vm.test.ts:144: expected answer")("yes");
  await until("a after:");
  expect(v.errors()).toEqual([]);
  expect(v.output()).toBe("a before: Form1\nb: Form2\na waited: yes\na after: Form1\n");
});

test("a block that aborts leaves no caller behind it", async () => {
  const v = await boot();
  speaker = "Form1";
  await v.interpret(`
import "gui/toolkit" for Button
var b = Button.new("Go")
Probe.keep(b)
b.onClick {|e|
  System.print("block: %(Probe.who())")
  Fiber.abort("boom")
}
`);
  speaker = "Form2";
  click(kept[0]);
  await until("block:");
  for (let i = 0; i < 5; i++) await tick();
  v.reset();
  await v.interpret(`System.print("script: %(Probe.who())")`);
  expect(v.errors()).toEqual([]);
  expect(v.output()).toBe("script: Form2\n");
});

test("a block whose caller has ended is not fired", async () => {
  const v = await boot();
  speaker = "Form1";
  await v.interpret(`
import "gui/toolkit" for Button
var b = Button.new("Go")
Probe.keep(b)
b.onClick {|e| System.print("clicked") }
`);
  expect(v.errors()).toEqual([]);
  lifetime("Form1").abort();
  speaker = "Form2";
  click(kept[0]);
  for (let i = 0; i < 10; i++) await tick();
  expect(v.output()).toBe("");
});
