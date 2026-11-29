import type { AnyDesc } from "./define.ts";
import { requiredProperty as requiredFixtureProperty } from "../../std/testing/required.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
// The generated round trip (plan §7): for every registered descriptor, drive
// each member through the REAL VM — the generated Wren class, the
// `Host.callJSON`/`callBin` bridge, the generated dispatcher — against a
// recording implementation, and check what the implementation saw and what
// Wren got back. A second pass sends each parameter a value of the wrong
// Wren class and expects the stdlib's `Ensure` message naming it.
//
// Registered descriptors cover what ships; the Kit fixture below covers the
// DSL features no shipped binding uses yet (handles, values, callbacks,
// events, inheritance, oneOf, defaults), so M1's first `t.fn` or
// `defineValue` lands on tested ground.

import { describe, expect, test } from "bun:test";
import { createTestVM, tick, type TestVM } from "../test-vm.ts";
import { GENERATED_MODULES } from "../generated/index.ts";
import {
  classRef,
  constant,
  ctor,
  defineClass,
  defineService,
  defineValue,
  event,
  implement,
  instanceOf,
  method,
  prop,
  type ServiceDesc,
  type ServiceImpl,
  type ValueDesc,
  type WrenCallback,
} from "./index.ts";
import { bindHost } from "./dispatch.ts";
import { emitWren, reachable } from "./emit-wren.ts";
import { t, type WrenType } from "./types.ts";
import { Timers } from "../generated/std/timers/Timers.ts";
import { Timer } from "../generated/std/timers/Timer.ts";

// ── Samples ──────────────────────────────────────────────────────────────

const BYTES = new Uint8Array([0, 1, 10, 13, 34, 37, 92, 127, 128, 255]);

/** A host-side value of `type` that exercises escaping. */
function sample(type: WrenType): unknown {
  switch (type.type) {
    case "string":
    // Any value's text (`@wren-text`): a String is its own.
    case "text":
      return 'he said "hi" %(x) \\ and\nleft';
    case "path":
      return "/Home/round trip/a%b.txt";
    case "int":
      return 7;
    case "num":
      return 2.5;
    case "bool":
      return true;
    case "any":
      return [1, "two", null];
    case "bytes":
      return BYTES;
    case "enum":
      return requireFixture(type.options, "roundtrip.test.ts:65: expected type.options").at(-1);
    case "list":
      return [
        sample(requireFixture(type.of, "roundtrip.test.ts:67: expected type.of")),
        sample(requireFixture(type.of, "roundtrip.test.ts:67: expected type.of")),
      ];
    case "record":
      if (type.fields)
        return Object.fromEntries(Object.entries(type.fields).map(([k, f]) => [k, sample(f)]));
      // A map of one element type (`t.map(of)`): its values are that type.
      if (type.of) return { k: sample(type.of), n: sample(type.of) };
      return { k: "v", n: 1 };
    case "oneOf":
      return sample(
        requireFixture(
          requireFixture(type.anyOf, "roundtrip.test.ts:75: expected type.anyOf").at(-1),
          "roundtrip.test.ts:75: expected type.anyOf!.at(-1)",
        ),
      );
    case "void":
      return undefined;
    default:
      throw new Error(`no plain sample for ${type.type}`);
  }
}

/** A value of the wrong Wren class for `type`, and the class `Ensure` names. */
function wrong(type: WrenType): [string, string] | null {
  switch (type.type) {
    case "string":
    case "path":
    case "bytes":
      return ["42", "Expected 'String' argument"];
    case "int":
      return ["1.5", "Expected integer (Num) argument"];
    case "num":
      return ['"x"', "Expected 'Num' argument"];
    case "bool":
      return ["1", "Expected 'Bool' argument"];
    case "list":
      return ['"x"', "Expected 'List' argument"];
    case "record":
      return ['"x"', "Expected 'Map' argument"];
    case "enum":
      return ['"nope"', "Expected one of"];
    case "oneOf":
      return ["true", "argument"];
    default:
      return null;
  }
}

/** Plain types only: the generator's scope. */
function plain(type: WrenType): boolean {
  if (type.type === "handle" || type.type === "value" || type.type === "fn") return false;
  if (type.of && !plain(type.of)) return false;
  if (Object.values(type.fields ?? {}).some((f) => !plain(f))) return false;
  return (type.anyOf ?? []).every(plain);
}

function wrenString(text: string): string {
  return JSON.stringify(text).replace(/%/g, "\\%");
}

/** A JS value as a Wren literal. */
function wrenValue(v: unknown): string {
  if (v == null) return "null";
  if (typeof v === "string") return wrenString(v);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v instanceof Uint8Array)
    return `"${[...v].map((b) => `\\x${b.toString(16).padStart(2, "0")}`).join("")}"`;
  if (Array.isArray(v)) return `[${v.map(wrenValue).join(", ")}]`;
  return `{${Object.entries(v)
    .map(([k, x]) => `${wrenString(k)}: ${wrenValue(x)}`)
    .join(", ")}}`;
}

// ── The generator ────────────────────────────────────────────────────────

interface Seen {
  member: string;
  args: Record<string, unknown>;
}

/** The static members a service or a value class (its statics) answers. */
type Callable = ServiceDesc | ValueDesc;
const staticsOf = (desc: Callable) => (desc.kind === "service" ? desc.methods : desc.statics);

function recording(desc: Callable, seen: Seen[]): ServiceImpl<ServiceDesc> {
  const members = Object.fromEntries(
    Object.entries(staticsOf(desc)).map(([member, m]) => [
      member,
      (args: Record<string, unknown>) => {
        seen.push({ member, args });
        return sample(m.returns);
      },
    ]),
  );
  // A value's statics are grouped (`{ statics }`), as its generated host is.
  return (desc.kind === "value" ? { statics: members } : members) as ServiceImpl<ServiceDesc>;
}

async function roundTripService(desc: Callable, library?: string): Promise<void> {
  const seen: Seen[] = [];
  const echoed: unknown[] = [];
  const recorded = { desc, impl: recording(desc, seen) };
  // A `@wren-thread vm` module is answered in the VM's thread, not the page.
  const local = desc.thread === "vm";
  const binding = bindHost(local ? [] : [recorded]);
  const vm: TestVM = await createTestVM({
    stdlib: true,
    ...(library ? { library } : {}),
    ...(local ? { localBindings: [recorded] } : {}),
    methods: {
      ...binding.methods,
      "rt.echo": (json) => {
        echoed.push(JSON.parse(json));
        return "null";
      },
    },
    binMethods: {
      ...binding.binMethods,
      "rt.echoBin": (bytes) => {
        echoed.push(bytes.slice());
        return null;
      },
    },
  });
  // A generated class is reached only by import; a fixture lives in "main".
  const head = desc.module === "main" ? "" : `import "${desc.module}" for ${desc.name}\n`;
  try {
    for (const [member, m] of Object.entries(staticsOf(desc))) {
      const types = Object.values(m.params);
      if (!types.every(plain) || !plain(m.returns)) continue;
      const names = Object.keys(m.params);
      let required = names.length;
      while (required > 0) {
        const name = names[required - 1];
        if (name === undefined) throw new Error("missing parameter name");
        const param = m.params[name];
        if (!param) throw new Error("missing parameter");
        if (!param.optional) break;
        required--;
      }
      for (let arity = required; arity <= names.length; arity++) {
        const given = names.slice(0, arity);
        const values = given.map((n) => sample(m.params[n]));
        const call = `${desc.name}.${member}(${values.map(wrenValue).join(", ")})`;
        const echo =
          m.returns.type === "bytes"
            ? `Host.callBin("rt.echoBin", ${call})`
            : `Host.callJSON("rt.echo", ${call})`;
        seen.length = 0;
        echoed.length = 0;
        vm.reset();
        const rc = await vm.interpret(`${head}${echo}\n`);
        const label = `${call} [arity ${String(arity)}]`;
        expect({ label, errors: vm.errors() }).toEqual({ label, errors: [] });
        expect(rc).toBe(0);
        // The implementation saw each given arg typed as declared, an omitted
        // optional as null, and an omitted defaulted one as its default.
        const want: Record<string, unknown> = {};
        names.forEach((n, i) => {
          const ty = m.params[n];
          if (i < arity) want[n] = values[i];
          else want[n] = ty.default ?? null;
        });
        expect(seen).toEqual([{ member, args: want }]);
        // …and Wren got the implementation's return value back intact.
        const ret = sample(m.returns);
        expect(echoed).toEqual([ret === undefined ? null : ret]);
      }
      // Every checked parameter rejects a value of the wrong Wren class, by name.
      for (const [i, n] of names.entries()) {
        const bad = wrong(m.params[n]);
        if (!bad) continue;
        const args = names.map((p, j) => (j === i ? bad[0] : wrenValue(sample(m.params[p]))));
        seen.length = 0;
        vm.reset();
        const rc = await vm.interpret(`${head}${desc.name}.${member}(${args.join(", ")})\n`);
        expect(rc).toBe(2);
        const message = vm.errors().find((e) => e.type === 1)?.message ?? "";
        expect(message).toContain(bad[1]);
        expect(message).toContain(`'${n}'`);
        expect(seen).toEqual([]);
      }
    }
  } finally {
    await vm.dispose();
    binding.dispose();
  }
}

// ── The fixture: every DSL feature no shipped binding uses yet ────────────

const RtBase = defineClass("RtBase", {
  description: "A base class with a read-only prop, a method and an event.",
  props: { name: prop(t.string, "The instance's name.", { readOnly: true }) },
  methods: { poke: method({}, t.void, "Records a poke.") },
  events: { Ping: event({ n: t.int }, "Fired by the host with a count.") },
});

const RtMouse = defineValue("RtMouse", {
  description: "A value carrying a handle and an enum.",
  fields: {
    button: t.enum(["left", "right"]),
    x: t.num,
    sender: t.handle(RtBase),
  },
});

const RtWheel = defineValue("RtWheel", {
  description: "A value extending another.",
  extends: RtMouse,
  fields: { delta: t.int },
});

const RtWidget = defineClass("RtWidget", {
  description: "A subclass with settable props and value-carrying events.",
  extends: RtBase,
  props: {
    caption: prop(t.string, "The caption."),
    enabled: prop(t.bool, "Whether it responds."),
    tint: prop(t.optional(t.string), "An optional string; null clears it."),
  },
  methods: {
    move: method(
      { left: t.num, top: t.num, width: t.optional(t.num), height: t.default(t.num, 10) },
      t.void,
      "Moves it; trailing params optional, height defaults to 10.",
    ),
    describe: method({ prefix: t.string }, t.string, "A string built from the caption."),
  },
  events: {
    Click: event({ at: t.value(RtMouse) }, "Clicked, with the mouse."),
    Wheel: event({ e: t.value(RtWheel), extra: t.optional(t.string) }, "Wheeled."),
  },
});

const Kit = defineService("RtKit", {
  description: "A service exercising every parameter kind.",
  methods: {
    make: method({ name: t.string }, t.handle(RtWidget), "A new widget."),
    same: method({ w: t.handle(RtBase) }, t.handle(RtBase), "Returns its argument."),
    all: method({}, t.list(t.handle(RtWidget)), "Every widget made so far."),
    where: method({}, t.value(RtWheel), "A value with a handle inside."),
    take: method({ m: t.value(RtMouse) }, t.string, "Reads a value back."),
    every: method(
      { ms: t.num, fn: t.fn({ tick: t.int, who: t.handle(RtWidget) }) },
      t.void,
      "Keeps a block to call back.",
    ),
    pick: method(
      { mode: t.enum(["a", "b"]), n: t.default(t.int, 3) },
      t.string,
      "An enum and a defaulted int.",
    ),
    prompt: method(
      {
        message: t.string,
        options: t.optional(t.oneOf(t.string, t.record({ title: t.optional(t.string) }))),
      },
      t.optional(t.string),
      "A String-or-Map parameter.",
    ),
    pack: method(
      { tag: t.string, data: t.bytes },
      t.bytes,
      "Bytes in and out, with a JSON header.",
    ),
    sum: method({ xs: t.list(t.num) }, t.num, "A typed list."),
  },
});

const RtLists = defineService("RtLists", {
  description: "Exercises the bulk string-list bridge.",
  methods: {
    send: method(
      { values: t.list(t.string), tag: t.string, versions: t.optional(t.list(t.string)) },
      t.int,
      "Receives two lists and a scalar.",
    ),
    bytes: method(
      { values: t.list(t.string), data: t.bytes },
      t.bytes,
      "Receives a list beside raw bytes.",
    ),
  },
});

test("generated bindings bulk-marshal string lists, including optional lists and bytes", async () => {
  const seen: unknown[] = [];
  const binding = bindHost([
    implement(RtLists, {
      send: (args) => {
        seen.push(args);
        return args.values.length;
      },
      bytes: (args) => {
        seen.push(args);
        return args.data;
      },
    }),
  ]);
  const vm = await createTestVM({
    stdlib: true,
    library: emitWren(reachable([RtLists])),
    methods: binding.methods,
    binMethods: binding.binMethods,
  });
  try {
    expect(
      await vm.interpret(`
var n = RtLists.send(["a:\\n🎵" + String.fromByte(0), ""], "tag", ["v\\n1", ""])
var m = RtLists.send([], "empty", null)
var b = RtLists.bytes(["🎵"], String.fromByte(0) + String.fromByte(255))
var bom = String.fromCodePoint(65279) + "x"
var c = RtLists.send([bom, "y"], "bom", null)
var d = RtLists.send(["", bom], "bom", null)
System.print("%(n),%(m),%(b.bytes.count)")
`),
    ).toBe(0);
    expect(vm.output()).toContain("2,0,2");
    expect(seen).toEqual([
      { values: ["a:\n🎵\0", ""], tag: "tag", versions: ["v\n1", ""] },
      { values: [], tag: "empty", versions: null },
      { values: ["🎵"], data: new Uint8Array([0, 255]) },
      { values: ["\uFEFFx", "y"], tag: "bom", versions: null },
      { values: ["", "\uFEFFx"], tag: "bom", versions: null },
    ]);
    vm.reset();
    expect(await vm.interpret('RtLists.send([42], "bad", null)')).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toBe(
      'rtlists.send: arg "values" expected list of string, got list',
    );
    vm.reset();
    expect(await vm.interpret('RtLists.send(["a", null], "bad", null)')).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toBe(
      'rtlists.send: arg "values" expected list of string, got list',
    );
    vm.reset();
    expect(await vm.interpret('RtLists.send(["a"], "bad", [42])')).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toBe(
      'rtlists.send: arg "versions" expected list of string, got list',
    );
    expect(seen).toHaveLength(5);
  } finally {
    await vm.dispose();
    binding.dispose();
  }
});

describe("generated round trip, every registered descriptor", () => {
  // A class (TimerHandle) has no static members: its instances are the
  // handle round trip below.
  for (const desc of GENERATED_MODULES.flatMap<AnyDesc>((m) => m.descriptors)) {
    if (desc.kind === "class") continue;
    if (desc.kind === "topic")
      throw new Error(`Roundtrip service fixture needs a topic-specific driver for ${desc.topic}`);
    test(desc.name, async () => {
      await roundTripService(desc);
    });
  }
  test("the Kit fixture's plain members", async () => {
    await roundTripService(Kit, emitWren(reachable([Kit])));
  });
});

// ── Handles, values, callbacks and events ───────────────────────────────

function kitWorld() {
  const log: string[] = [];
  const widgets: ReturnType<typeof widget>[] = [];
  let kept: WrenCallback<{ tick: number; who: ReturnType<typeof widget> }> | null = null;
  const fires: {
    Click?: (a: { at: { button: "left" | "right"; x: number; sender: unknown } }) => void;
  } = {};
  function widget(name: string) {
    const state = { caption: name, enabled: true, tint: null as string | null };
    const w = implement(RtWidget, {
      props: {
        name: { get: () => name },
        caption: { get: () => state.caption, set: (v) => void (state.caption = v) },
        enabled: { get: () => state.enabled, set: (v) => void (state.enabled = v) },
        tint: { get: () => state.tint, set: (v) => void (state.tint = v) },
      },
      methods: {
        poke: () => void log.push(`poke ${name}`),
        move: ({ left, top, width, height }) =>
          void log.push(
            `move ${String(left)},${String(top)},${String(width ?? "-")},${String(height)}`,
          ),
        describe: ({ prefix }) => `${prefix}${state.caption}`,
      },
      wire: (fire) => {
        fires.Click = fire.Click as never;
        (w as unknown as { ping: typeof fire.Ping }).ping = fire.Ping;
        (w as unknown as { wheel: typeof fire.Wheel }).wheel = fire.Wheel;
        return () => void log.push(`unwire ${name}`);
      },
    });
    return Object.assign(w, { state });
  }
  const kit = implement(Kit, {
    make: ({ name }) => {
      const w = widget(name);
      widgets.push(w);
      return w;
    },
    same: ({ w }) => w,
    all: () => widgets,
    // The real VM must retain this derived object as a base handle (w.sender == a).
    // @ts-expect-error Instance wire callbacks are invariant in their event maps; the runtime resolves the registered derived descriptor.
    where: () => ({ button: "right", x: 3, sender: widgets[0], delta: -2 }),
    take: ({ m }) => {
      const sender = requireFixture(
        widgets.find((candidate) => Object.is(candidate, m.sender)),
        "roundtrip sender must retain the original widget identity",
      );
      return `${m.button}@${String(m.x)} from ${sender.state.caption}`;
    },
    every: ({ fn }) => {
      kept = fn;
    },
    pick: ({ mode, n }) => `${mode}${String(n)}`,
    prompt: ({ message, options }) =>
      `${message}|${typeof options === "string" ? options : (options?.title ?? "-")}`,
    pack: ({ tag, data }) => new Uint8Array([...new TextEncoder().encode(tag), ...data]),
    sum: ({ xs }) => xs.reduce((a, b) => a + b, 0),
  });
  return { log, widgets, kit, fires, kept: () => kept };
}

async function kitVM(world: ReturnType<typeof kitWorld>) {
  let vm: TestVM | null = null;
  const binding = bindHost([world.kit], {
    interpretLibrary: (src) =>
      requireFixture(vm, "roundtrip.test.ts:477: expected vm").interpret(src, { library: true }),
  });
  vm = await createTestVM({
    stdlib: true,
    library: emitWren(reachable([Kit])),
    methods: binding.methods,
    binMethods: binding.binMethods,
  });
  return { vm, binding };
}

describe("handles, values, callbacks and events on the real VM", () => {
  test("handles keep identity; props and inherited members dispatch", async () => {
    const world = kitWorld();
    const { vm, binding } = await kitVM(world);
    const rc = await vm.interpret(`
var a = RtKit.make("A")
var b = RtKit.make("B")
System.print(a is RtWidget && a is RtBase)
System.print(RtKit.same(a) == a)
System.print(RtKit.all()[1] == b)
System.print(a.name)
a.caption = "Go"
a.enabled = false
a.tint = "#112233"
a.tint = null
System.print(a.describe("> "))
a.poke()
a.move(1, 2)
a.move(1, 2, 30)
a.move(1, 2, 30, 40)
`);
    expect(vm.errors()).toEqual([]);
    expect(rc).toBe(0);
    expect(vm.output()).toBe("true\ntrue\ntrue\nA\n> Go\n");
    expect(world.widgets[0].state).toEqual({ caption: "Go", enabled: false, tint: null });
    expect(world.log).toEqual(["poke A", "move 1,2,-,10", "move 1,2,30,10", "move 1,2,30,40"]);
    await vm.dispose();
    binding.dispose();
  });

  test("a read-only prop has no setter; a wrong prop value names the setter", async () => {
    const world = kitWorld();
    const { vm, binding } = await kitVM(world);
    expect(await vm.interpret(`var a = RtKit.make("A")\na.name = "x"\n`)).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toContain(
      "does not implement 'name=(_)'",
    );
    vm.reset();
    expect(await vm.interpret(`a.enabled = "yes"\n`)).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toBe(
      "Expected 'Bool' argument for 'enabled'",
    );
    await vm.dispose();
    binding.dispose();
  });

  test("values cross as classes, carry handles, inherit fields and go back", async () => {
    const world = kitWorld();
    const { vm, binding } = await kitVM(world);
    const rc = await vm.interpret(`
var a = RtKit.make("A")
var w = RtKit.where()
System.print(w is RtWheel && w is RtMouse)
System.print([w.button, w.x, w.delta])
System.print(w.sender == a)
System.print(RtKit.take(w))
`);
    expect(vm.errors()).toEqual([]);
    expect(rc).toBe(0);
    expect(vm.output()).toBe("true\n[right, 3, -2]\ntrue\nright@3 from A\n");
    await vm.dispose();
    binding.dispose();
  });

  test("a block crosses as a callback the host can call and release", async () => {
    const world = kitWorld();
    const { vm, binding } = await kitVM(world);
    const rc = await vm.interpret(`
var a = RtKit.make("A")
RtKit.every(100) {|tick, who| System.print("tick %(tick) %(who == a)") }
`);
    expect(vm.errors()).toEqual([]);
    expect(rc).toBe(0);
    const kept = requireFixture(world.kept(), "roundtrip.test.ts:561: expected world.kept()");
    kept({ tick: 1, who: world.widgets[0] });
    kept({ tick: 2, who: world.widgets[0] });
    await tick();
    expect(vm.output()).toBe("tick 1 true\ntick 2 true\n");
    kept.release();
    kept({ tick: 3, who: world.widgets[0] });
    await tick();
    expect(vm.output()).toBe("tick 1 true\ntick 2 true\n");
    await vm.dispose();
    binding.dispose();
  });

  test("a block with too many parameters is refused before the host sees it", async () => {
    const world = kitWorld();
    const { vm, binding } = await kitVM(world);
    expect(await vm.interpret(`RtKit.every(1) {|a, b, c| null }\n`)).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toBe(
      "Expected 'Fn' with at most 2 parameters argument for 'fn'",
    );
    expect(world.kept()).toBeNull();
    await vm.dispose();
    binding.dispose();
  });

  test("events: on<Event> subscribes; fire validates and delivers values", async () => {
    const world = kitWorld();
    const { vm, binding } = await kitVM(world);
    await vm.interpret(`
var a = RtKit.make("A")
a.onPing {|n| System.print("ping %(n)") }
a.onClick {|at| System.print("click %(at.button) %(at.sender == a)") }
a.onWheel {|e, extra| System.print("wheel %(e.delta) %(extra)") }
`);
    expect(vm.errors()).toEqual([]);
    const w = world.widgets[0] as unknown as {
      ping: (a: { n: number }) => void;
      wheel: (a: { e: unknown; extra?: string }) => void;
    };
    w.ping({ n: 4 });
    requiredFixtureProperty(world.fires, "Click", "Missing test capability: Click").Click({
      at: { button: "left", x: 1, sender: world.widgets[0] },
    });
    w.wheel({ e: { button: "left", x: 0, sender: world.widgets[0], delta: 5 } });
    await tick();
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("ping 4\nclick left true\nwheel 5 null\n");
    expect(() => {
      w.ping({ n: 1.5 });
    }).toThrow('RtWidget.Ping: arg "n" expected int');
    await vm.dispose();
    binding.dispose();
    expect(world.log).toContain("unwire A");
  });

  test("oneOf branches on the Wren class; a default fills an omitted arg", async () => {
    const world = kitWorld();
    const { vm, binding } = await kitVM(world);
    await vm.interpret(`
System.print(RtKit.prompt("q"))
System.print(RtKit.prompt("q", "Anon"))
System.print(RtKit.prompt("q", {"title": "T"}))
System.print(RtKit.pick("b"))
System.print(RtKit.pick("a", 9))
System.print(RtKit.sum([1, 2, 3.5]))
`);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("q|-\nq|Anon\nq|T\nb3\na9\n6.5\n");
    vm.reset();
    expect(await vm.interpret(`RtKit.prompt("q", 5)\n`)).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toBe(
      "Expected 'String' or 'Map' argument for 'options'",
    );
    vm.reset();
    // Wren-side checks stop at the outer class; the host validates the rest.
    expect(await vm.interpret(`RtKit.sum([1, "x"])\n`)).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toBe(
      'rtkit.sum: arg "xs" expected list of num, got list',
    );
    await vm.dispose();
    binding.dispose();
  });

  test("a handle from a disposed binding is refused, not resolved", async () => {
    const world = kitWorld();
    const { vm, binding } = await kitVM(world);
    await vm.interpret(`var a = RtKit.make("A")\n`);
    binding.dispose();
    vm.reset();
    expect(await vm.interpret(`a.caption\n`)).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toContain("no longer exists");
    await vm.dispose();
  });
});

// ── VM members, constructors, constants, embedder-owned instances ─────────

const RtPoint = defineValue("RtPoint", {
  description: "A value built in Wren, with VM members.",
  fields: { x: t.num, y: t.num },
  constructors: {
    new: [
      ctor({ x: t.num, y: t.num }, "A point."),
      ctor({ x: t.num }, "A point on the x axis.", { wren: 'setMap_({"x": x, "y": 0})' }),
    ],
  },
  props: {
    length: prop(t.num, "Its distance from the origin.", {
      readOnly: true,
      wren: { get: "return (x * x + y * y).sqrt" },
    }),
    toString: prop(t.string, "The point as text.", {
      readOnly: true,
      wren: { get: 'return "(%(x), %(y))"' },
    }),
  },
  methods: {
    plus: method({ dx: t.num, dy: t.default(t.num, 0) }, t.any, "A moved copy.", {
      wren: "return RtPoint.new(x + dx, y + (dy == null ? 0 : dy))",
    }),
    "==": method({ other: t.any }, t.bool, "Same place.", {
      wren: "return other is RtPoint && other.x == x && other.y == y",
    }),
  },
});

const RtStage = defineService("RtStage", {
  description: "A service with constants, static props and a VM method.",
  constants: {
    red: constant("#ff0000", "Red."),
    none: constant(null, "Nothing."),
  },
  props: {
    title: prop(t.string, "The host's title.", { readOnly: true }),
    zoom: prop(t.num, "A settable host prop."),
    twice: prop(t.num, "Twice the zoom, in Wren.", {
      readOnly: true,
      wren: { get: "return RtStage.zoom * 2" },
    }),
  },
  methods: {
    shout: method({ text: t.text }, t.string, "Upper-cases any value's text."),
    hex: method({ n: t.int }, t.string, "A VM method.", { wren: 'return "#%(n)"' }),
  },
});

const RtNode = defineClass("RtNode", {
  description: "Embedder-owned instances whose events the VM delivers.",
  listeners: "vm",
  idGetter: false,
  props: {
    label: prop(t.text, "Any value, as text.", {
      design: { label: "Label", default: "x" },
    }),
    peer: prop(
      t.optional(t.oneOf(t.handle(classRef("RtNode")), t.string)),
      "Another node, or a note.",
    ),
    secret_: prop(t.string, "Plumbing.", { readOnly: true, internal: true }),
    layout: prop(t.enum(["a", "b"]), "Designer only.", {
      designOnly: true,
      design: {
        label: "Layout",
        options: [
          { value: "a", label: "0 - A" },
          { value: "b", label: "1 - B" },
        ],
      },
    }),
  },
  methods: {
    ping: method({}, t.string, "Answered by the host."),
  },
  events: {
    Click: event({ n: t.int }, "Clicked."),
    Load: event({}, "Loaded; code cannot subscribe.", { subscribable: false }),
  },
  constructors: {
    make: ctor({ id: t.string }, "Makes one.", { wren: "_id = id\nRefs_.add(id, this)" }),
  },
  wren: `
    id_ {
      System.print("touch %(_id)")
      return _id
    }
    on_(event, fn) { _on = [event, fn] }
    fired_ { _on }
  `,
});

describe("VM members, constructors, constants and embedder-owned instances", () => {
  test("a value built in Wren: constructors, VM props and methods, an operator", async () => {
    const vm = await createTestVM({ stdlib: true, library: emitWren([RtPoint]) });
    await vm.interpret(`
var p = RtPoint.new(3, 4)
System.print([p.length, p, RtPoint.new(2)])
System.print(p.plus(1) == RtPoint.new(4, 4))
System.print(p.plus(1, 1) == p)
System.print([p.toMap_["x"], p.toMap_["y"]])
`);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("[5, (3, 4), (2, 0)]\ntrue\nfalse\n[3, 4]\n");
    vm.reset();
    expect(await vm.interpret(`RtPoint.new("a", 1)\n`)).toBe(2);
    expect(vm.errors().find((e) => e.type === 1)?.message).toBe("Expected 'Num' argument for 'x'");
    await vm.dispose();
  });

  test("a service's constants, static props (host and VM) and VM methods; text", async () => {
    let zoom = 2;
    const binding = bindHost([
      implement(RtStage, {
        props: {
          title: { get: () => "Stage" },
          zoom: { get: () => zoom, set: (v) => void (zoom = v) },
        },
        shout: ({ text }) => text.toUpperCase(),
      }),
    ]);
    const vm = await createTestVM({
      stdlib: true,
      library: emitWren([RtStage]),
      methods: binding.methods,
    });
    await vm.interpret(`
System.print([RtStage.red, RtStage.none, RtStage.title, RtStage.twice])
RtStage.zoom = 5
System.print([RtStage.zoom, RtStage.hex(7)])
System.print([RtStage.shout("hi"), RtStage.shout(1.5), RtStage.shout(null), RtStage.shout(true)])
`);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("[#ff0000, null, Stage, 4]\n[5, #7]\n[HI, 1.5, , TRUE]\n");
    expect(zoom).toBe(5);
    await vm.dispose();
    binding.dispose();
  });

  test("embedder-owned instances resolve by the embedder's id, every call", async () => {
    const nodes = new Map<string, { label: string; peer: unknown }>();
    const instances = new Map<string, object>();
    const make = (id: string) => {
      const state = { label: id, peer: null as unknown };
      nodes.set(id, state);
      const inst = instanceOf(RtNode, {
        props: {
          label: { get: () => state.label, set: (v: string) => void (state.label = v) },
          peer: { get: () => state.peer, set: (v: unknown) => void (state.peer = v) },
          secret_: { get: () => `secret of ${id}` },
        },
        methods: { ping: () => `pong ${id}` },
      });
      instances.set(id, inst);
      return inst;
    };
    make("n1");
    make("n2");
    const binding = bindHost([], {
      classes: [RtNode],
      instances: {
        resolve: (id) => {
          const inst = instances.get(id);
          if (!inst) throw new Error(`no node ${id}`);
          return inst as never;
        },
        idOf: (inst) => [...instances].find(([, i]) => i === inst)?.[0],
      },
    });
    const vm = await createTestVM({
      stdlib: true,
      library: emitWren([RtNode]),
      methods: binding.methods,
    });
    await vm.interpret(`
var a = RtNode.make("n1")
var b = RtNode.make("n2")
a.label = 42
a.peer = b
System.print([a.label, a.peer == b, a.ping(), a.secret_])
a.peer = "note"
System.print(a.peer)
a.onClick {|e| null }
System.print(a.fired_[0])
`);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe(
      "touch n1\ntouch n1\ntouch n2\ntouch n1\ntouch n1\ntouch n1\ntouch n1\n[42, true, pong n1, secret of n1]\ntouch n1\ntouch n1\nnote\nClick\n",
    );
    expect(
      requireFixture(nodes.get("n1"), 'roundtrip.test.ts:844: expected nodes.get("n1")').label,
    ).toBe("42");
    // Rebuilt under the same id: the next call reaches the new one.
    make("n1");
    vm.reset();
    await vm.interpret(`System.print(a.label)\n`);
    expect(vm.output()).toBe("touch n1\nn1\n");
    // Not VM members: the design-only prop, the event code cannot subscribe.
    vm.reset();
    expect(await vm.interpret(`a.layout\n`)).toBe(2);
    vm.reset();
    expect(await vm.interpret(`a.onLoad {|e| null }\n`)).toBe(2);
    expect(binding.methods["rtnode.onClick"]).toBeUndefined();
    await vm.dispose();
    binding.dispose();
  });
});

// ── Bytes nested in values and blocks ────────────────────────────────────

const ALL_BYTES = Uint8Array.from({ length: 256 }, (_, i) => i);

const RtPacket = defineValue("RtPacket", {
  description: "A value with a bytes field.",
  fields: { tag: t.string, data: t.bytes },
});

const RtWire = defineService("RtWire", {
  description: "Bytes inside records, values and blocks.",
  methods: {
    take: method(
      { frame: t.record({ tag: t.string, data: t.bytes }) },
      t.int,
      "A record with a bytes field; answers how many bytes arrived.",
    ),
    packet: method({}, t.value(RtPacket), "A value with every byte value in it."),
    listen: method({ fn: t.fn({ data: t.bytes, tag: t.string }) }, t.void, "Keeps a block."),
    wait: method({}, t.void, "Parks until the host lets go."),
  },
});

describe("bytes nested in values, records and blocks", () => {
  async function wireVM() {
    let vm: TestVM | null = null;
    const seen: Uint8Array[] = [];
    let kept: WrenCallback<{ data: Uint8Array; tag: string }> | null = null;
    let release: (() => void) | null = null;
    const binding = bindHost(
      [
        implement(RtWire, {
          take: ({ frame }) => {
            seen.push(frame.data);
            return frame.data.length;
          },
          packet: () => ({ tag: "all", data: ALL_BYTES }),
          listen: ({ fn }) => {
            kept = fn;
          },
          wait: () => new Promise<void>((r) => (release = r)),
        }),
      ],
      {
        interpretLibrary: (src) =>
          requireFixture(vm, "roundtrip.test.ts:904: expected vm").interpret(src, {
            library: true,
          }),
      },
    );
    vm = await createTestVM({
      stdlib: true,
      library: emitWren(reachable([RtWire])),
      methods: binding.methods,
      binMethods: binding.binMethods,
    });
    return {
      vm,
      binding,
      seen,
      fire: (tag: string) => {
        requireFixture(kept, "roundtrip.test.ts:917: expected kept")({ data: ALL_BYTES, tag });
      },
      release: () => release?.(),
    };
  }

  // Every byte value, as the script checks it: each byte where it belongs.
  const CHECK = `
var check = Fn.new {|tag, b|
  var ok = b.bytes.count == 256
  for (i in 0...256) if (ok && b.bytes[i] != i) ok = false
  System.print("%(tag) %(ok)")
}
`;

  test("a record's bytes field reaches the host byte for byte", async () => {
    const { vm, binding, seen } = await wireVM();
    const all = `"${[...ALL_BYTES].map((b) => `\\x${b.toString(16).padStart(2, "0")}`).join("")}"`;
    await vm.interpret(`System.print(RtWire.take({"tag": "t", "data": ${all}}))\n`);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("256\n");
    expect([...seen[0]]).toEqual([...ALL_BYTES]);
    await vm.dispose();
    binding.dispose();
  });

  test("a value's bytes field arrives as a String of those bytes", async () => {
    const { vm, binding } = await wireVM();
    await vm.interpret(`${CHECK}check.call("value", RtWire.packet().data)\n`);
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("value true\n");
    await vm.dispose();
    binding.dispose();
  });

  test("a block's bytes arg arrives intact, fired idle and while a call waits", async () => {
    const { vm, binding, fire, release } = await wireVM();
    await vm.interpret(`${CHECK}RtWire.listen {|data, tag| check.call(tag, data) }\n`);
    // Idle: the block runs through a queued Callbacks_.fireQueue_ literal.
    fire("idle");
    await tick();
    // Parked: the call answers early and the block rides the resume reply.
    const waiting = vm.interpret(`RtWire.wait()\nSystem.print("woke")\n`);
    await tick();
    fire("parked");
    await tick();
    release();
    await waiting;
    await tick();
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("idle true\nparked true\nwoke\n");
    await vm.dispose();
    binding.dispose();
  });
});

test("host event subscriptions adopt their callback owner before synchronous delivery", async () => {
  const world = kitWorld();
  const adopted: number[] = [];
  const fired: number[] = [];
  const errors: Array<{ id: number; message: string }> = [];
  let vm: TestVM | null = null;
  const binding = bindHost([world.kit], {
    blockCaller: (id) => void adopted.push(id),
    interpretLibrary: (source) => {
      const match = /^Callbacks_\.(?:fire\((\d+),|fireQueue_\(\d+,\s*(\d+),)/.exec(source);
      const id = match?.[1] ?? match?.[2];
      if (id) {
        expect(adopted).toContain(Number(id));
        fired.push(Number(id));
      }
      return requireFixture(vm, "roundtrip.test.ts:986: expected vm").interpret(source, {
        library: true,
      });
    },
    onEventError: (id, error) =>
      errors.push({ id, message: error instanceof Error ? error.message : String(error) }),
  });
  vm = await createTestVM({
    stdlib: true,
    library: emitWren(reachable([Kit])),
    methods: binding.methods,
    binMethods: binding.binMethods,
  });
  try {
    expect(
      await vm.interpret('var owned = RtKit.make("owned")\nowned.onClick {|e| System.print(e.x) }'),
    ).toBe(0);
    expect(adopted).toHaveLength(1);
    requiredFixtureProperty(world.fires, "Click", "Missing test capability: Click").Click({
      at: { button: "left", x: 2, sender: world.widgets[0] },
    });
    expect(fired).toEqual(adopted);
    expect(() => {
      requiredFixtureProperty(world.fires, "Click", "Missing test capability: Click").Click({
        at: { button: "left", x: "bad" as never, sender: world.widgets[0] },
      });
    }).not.toThrow();
    expect(errors).toEqual([
      {
        id: adopted[0],
        message: 'RtWidget.Click: arg "at" expected value, got object',
      },
    ]);
    binding.releaseCallback(adopted[0]);
    requiredFixtureProperty(world.fires, "Click", "Missing test capability: Click").Click({
      at: { button: "left", x: 3, sender: world.widgets[0] },
    });
    expect(fired).toEqual(adopted);
    await vm.interpret("owned.onClick {|e| System.print(e.x) }");
    expect(adopted).toHaveLength(2);
    requiredFixtureProperty(world.fires, "Click", "Missing test capability: Click").Click({
      at: { button: "left", x: 4, sender: world.widgets[0] },
    });
    expect(fired).toEqual([adopted[0], adopted[1]]);
  } finally {
    await vm.dispose();
    binding.dispose();
  }
});

// ── Coalescing events ───────────────────────────────────────────────────

const RtSpot = defineValue("RtSpot", {
  description: "Where a drag is over a pad.",
  fields: { state: t.enum(["enter", "over", "leave"]), x: t.num },
});

const RtPad = defineClass("RtPad", {
  description: "A drop target whose over-moves coalesce.",
  events: {
    Spot: event({ e: t.value(RtSpot) }, "A drag entered, moved over or left the pad.", {
      coalesce: { when: { field: "state", equals: "over" } },
    }),
  },
});

const Pads = defineService("RtPads", {
  description: "Makes pads.",
  methods: { make: method({}, t.handle(RtPad), "A new pad.") },
});

describe("coalescing events", () => {
  test("a borrowed event runs inside its host call; an ordinary event runs after", async () => {
    const Frame = defineClass("RtBorrowedFrame", {
      description: "A frame with a borrowed paint event.",
      methods: {
        repaint: method({}, t.void, "Ask for a paint."),
        ping: method({}, t.void, "Raise an ordinary event."),
        both: method({}, t.void, "Raise ordinary and borrowed events in one call."),
      },
      events: {
        Paint: event({}, "Draw this frame.", { borrowed: true }),
        Ping: event({}, "An ordinary event."),
      },
    });
    const Frames = defineService("RtBorrowedFrames", {
      description: "Makes frames.",
      methods: { make: method({}, t.handle(Frame), "A new frame.") },
    });
    let fire!: Record<"Paint" | "Ping", (args: Record<string, never>) => void>;
    const hostFrame = implement(Frame, {
      props: {},
      methods: {
        repaint: () => {
          fire.Paint({});
        },
        ping: () => {
          fire.Ping({});
        },
        both: () => {
          fire.Ping({});
          fire.Paint({});
        },
      },
      wire: (events) => void (fire = events),
    });
    let vm: TestVM | null = null;
    const settled: Array<{ failed: number | null; early?: boolean }> = [];
    const binding = bindHost([implement(Frames, { make: () => hostFrame })], {
      interpretLibrary: (source) =>
        requireFixture(vm, "roundtrip.test.ts:1083: expected vm").interpret(source, {
          library: true,
        }),
      onBlockSettled: (value) => void settled.push(value),
    });
    vm = await createTestVM({
      thread: "worker",
      stdlib: true,
      library: emitWren(reachable([Frames])),
      methods: binding.methods,
    });
    try {
      expect(
        await vm.interpret(`var frame = RtBorrowedFrames.make()
var fail = false
frame.onPaint {
  if (fail) {
    Fiber.abort("paint failed")
  } else {
    System.print("paint")
  }
}
frame.onPing { System.print("ping") }
frame.repaint()
System.print("after paint")
frame.ping()
System.print("after ping")`),
      ).toBe(0);
      for (let i = 0; i < 100 && !vm.output().split("\n").includes("ping"); i++) await tick();
      expect(vm.errors()).toEqual([]);
      expect(vm.output()).toBe("paint\nafter paint\nafter ping\nping\n");
      vm.reset();
      expect(await vm.interpret('fail = true\nframe.both()\nSystem.print("after both")')).toBe(0);
      for (let i = 0; i < 100 && !vm.output().split("\n").includes("ping"); i++) await tick();
      expect(vm.output()).toBe("after both\nping\n");
      expect(vm.errors().some((error) => error.message === "paint failed")).toBe(true);
      expect(settled.some((value) => value.failed !== null && value.early)).toBe(true);
    } finally {
      await vm.dispose();
      binding.dispose();
    }
  });
  test("timer descriptors merge repeating ticks, but not one-shot callbacks", () => {
    expect(Timers.methods.every.params.fn.coalesce).toEqual({});
    expect(Timers.methods.after.params.fn.coalesce).toBeUndefined();
    expect(Timer.events.Tick.coalesce).toEqual({});
  });

  test("a coalescing block parameter sends the first and newest calls", async () => {
    const Clock = defineService("RtClock", {
      description: "A callback clock.",
      methods: {
        keep: method({ fn: t.fn({ n: t.int }, { coalesce: {} }) }, t.void, "Keep a tick."),
      },
    });
    const callbacks: { tick?: WrenCallback<{ n: number }> } = {};
    const bindingHost = implement(Clock, { keep: ({ fn }) => void (callbacks.tick = fn) });
    let vm: TestVM | null = null;
    const idle: boolean[] = [];
    const binding = bindHost([bindingHost], {
      interpretLibrary: (source) =>
        requireFixture(vm, "roundtrip.test.ts:1141: expected vm").interpret(source, {
          library: true,
        }),
      onBlockSettled: ({ kind, idle: quiet }) => {
        if (kind === "fire") idle.push(quiet);
      },
    });
    vm = await createTestVM({
      stdlib: true,
      library: emitWren(reachable([Clock])),
      methods: binding.methods,
    });
    try {
      expect(await vm.interpret("RtClock.keep {|n| System.print(n) } ")).toBe(0);
      for (let n = 1; n <= 100; n++)
        requireFixture(callbacks.tick, "roundtrip.test.ts:1154: expected tickBlock")({ n });
      for (let i = 0; i < 100 && !vm.output().includes("100"); i++) await tick();
      expect(vm.output()).toBe("1\n100\n");
      expect(idle).toEqual([false, true]);
    } finally {
      await vm.dispose();
      binding.dispose();
    }
  });
  test("only matching calls merge, into the block's latest waiting call", async () => {
    let spot: ((a: { e: { state: string; x: number } }) => void) | null = null;
    const pads = implement(Pads, {
      make: () =>
        implement(RtPad, {
          props: {},
          methods: {},
          wire: (fire) => void (spot = fire.Spot as never),
        }),
    });
    let vm: TestVM | null = null;
    const binding = bindHost([pads], {
      interpretLibrary: (src) =>
        requireFixture(vm, "roundtrip.test.ts:1174: expected vm").interpret(src, { library: true }),
    });
    vm = await createTestVM({
      stdlib: true,
      library: emitWren(reachable([Pads])),
      methods: binding.methods,
      binMethods: binding.binMethods,
    });
    try {
      await vm.interpret(`
var pad = RtPads.make()
pad.onSpot {|e| System.print("%(e.state) %(e.x)") }
`);
      expect(vm.errors()).toEqual([]);
      vm.reset();
      // In one turn: the first is queued, the rest wait for it. "over" moves
      // merge only into an "over" that is the block's latest waiting call,
      // so an enter or a leave is never merged away or passed.
      const states = ["enter", "over", "over", "leave", "enter", "over", "over"];
      states.forEach((state, i) => {
        requireFixture(spot, "roundtrip.test.ts:1194: expected spot")({ e: { state, x: i + 1 } });
      });
      for (let i = 0; i < 40 && !vm.output().includes("over 7"); i++) await tick();
      expect(vm.errors()).toEqual([]);
      expect(vm.output()).toBe("enter 1\nover 3\nleave 4\nenter 5\nover 7\n");
    } finally {
      await vm.dispose();
      binding.dispose();
    }
  });

  test("every generated rule names fields of its event's sample", () => {
    const rules: string[] = [];
    for (const desc of GENERATED_MODULES.flatMap<AnyDesc>((m) => m.descriptors)) {
      if (desc.kind !== "class") continue;
      for (const [name, e] of Object.entries(desc.events)) {
        const rule = e.coalesce;
        if (!rule) continue;
        rules.push(`${desc.name}.${name}`);
        const fields = e.args["e"]?.fields ?? {};
        for (const field of [rule.when?.field, rule.per])
          if (field !== undefined)
            expect([desc.name, name, field in fields]).toEqual([desc.name, name, true]);
        if (rule.when) {
          const f = fields[rule.when.field] as { readonly options?: readonly string[] } | undefined;
          if (f?.options) expect(f.options).toContain(rule.when.equals);
        }
      }
    }
    expect(rules).toEqual<unknown>(
      expect.arrayContaining(["Widget.DragOver", "Widget.MouseMove", "Widget.Resize"]),
    );
  });
});
