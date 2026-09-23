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
import { STDLIB_SERVICES } from "../stdlib/services.ts";
import {
  defineClass,
  defineService,
  defineValue,
  event,
  implement,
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

// ── Samples ──────────────────────────────────────────────────────────────

const BYTES = new Uint8Array([0, 1, 10, 13, 34, 37, 92, 127, 128, 255]);

/** A host-side value of `type` that exercises escaping. */
function sample(type: WrenType): unknown {
  switch (type.type) {
    case "string":
      return 'he said "hi" %(x) \\ and\nleft';
    case "path":
      return "/Home/round trip/a%b.txt";
    case "color":
      return "#4a90d9";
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
      return type.options!.at(-1);
    case "list":
      return [sample(type.of!), sample(type.of!)];
    case "record":
      return type.fields
        ? Object.fromEntries(Object.entries(type.fields).map(([k, f]) => [k, sample(f)]))
        : { k: "v", n: 1 };
    case "oneOf":
      return sample(type.anyOf!.at(-1)!);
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
    case "color":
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
const staticsOf = (desc: Callable) =>
  desc.kind === "service" ? desc.methods : (desc.statics ?? {});

function recording(desc: Callable, seen: Seen[]): ServiceImpl<ServiceDesc> {
  return Object.fromEntries(
    Object.entries(staticsOf(desc)).map(([member, m]) => [
      member,
      (args: Record<string, unknown>) => {
        seen.push({ member, args });
        return sample(m.returns);
      },
    ]),
  ) as ServiceImpl<ServiceDesc>;
}

async function roundTripService(desc: Callable, library?: string): Promise<void> {
  const seen: Seen[] = [];
  const echoed: unknown[] = [];
  const binding = bindHost([{ desc, impl: recording(desc, seen) }]);
  const vm: TestVM = await createTestVM({
    stdlib: true,
    ...(library ? { library } : {}),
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
  try {
    for (const [member, m] of Object.entries(staticsOf(desc))) {
      const types = Object.values(m.params);
      if (!types.every(plain) || !plain(m.returns)) continue;
      const names = Object.keys(m.params);
      let required = names.length;
      while (required > 0 && m.params[names[required - 1]!]!.optional) required--;
      for (let arity = required; arity <= names.length; arity++) {
        const given = names.slice(0, arity);
        const values = given.map((n) => sample(m.params[n]!));
        const call = `${desc.name}.${member}(${values.map(wrenValue).join(", ")})`;
        const echo =
          m.returns.type === "bytes"
            ? `Host.callBin("rt.echoBin", ${call})`
            : `Host.callJSON("rt.echo", ${call})`;
        seen.length = 0;
        echoed.length = 0;
        vm.reset();
        const rc = await vm.interpret(`${echo}\n`);
        const label = `${call} [arity ${arity}]`;
        expect({ label, errors: vm.errors() }).toEqual({ label, errors: [] });
        expect(rc).toBe(0);
        // The implementation saw each given arg typed as declared, an omitted
        // optional as null, and an omitted defaulted one as its default.
        const want: Record<string, unknown> = {};
        names.forEach((n, i) => {
          const ty = m.params[n]!;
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
        const bad = wrong(m.params[n]!);
        if (!bad) continue;
        const args = names.map((p, j) => (j === i ? bad[0] : wrenValue(sample(m.params[p]!))));
        seen.length = 0;
        vm.reset();
        const rc = await vm.interpret(`${desc.name}.${member}(${args.join(", ")})\n`);
        expect(rc).toBe(2);
        const message = vm.errors().find((e) => e.type === 1)?.message ?? "";
        expect(message).toContain(bad[1]);
        expect(message).toContain(`'${n}'`);
        expect(seen).toEqual([]);
      }
    }
  } finally {
    vm.dispose();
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
    tint: prop(t.optional(t.color), "A colour; null follows the theme."),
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

describe("generated round trip, every registered descriptor", () => {
  // A class (TimerHandle) has no static members: its instances are the
  // handle round trip below.
  for (const desc of STDLIB_SERVICES) {
    if (desc.kind === "class") continue;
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
          void log.push(`move ${left},${top},${width ?? "-"},${height}`),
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
    where: () => ({ button: "right", x: 3, sender: widgets[0]!, delta: -2 }),
    take: ({ m }) =>
      `${m.button}@${m.x} from ${(m.sender as ReturnType<typeof widget>).state.caption}`,
    every: ({ fn }) => {
      kept = fn;
    },
    pick: ({ mode, n }) => `${mode}${n}`,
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
    interpretLibrary: (src) => vm!.interpret(src, { library: true }),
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
    expect(world.widgets[0]!.state).toEqual({ caption: "Go", enabled: false, tint: null });
    expect(world.log).toEqual(["poke A", "move 1,2,-,10", "move 1,2,30,10", "move 1,2,30,40"]);
    vm.dispose();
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
      "Expected 'Bool' argument for 'value'",
    );
    vm.dispose();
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
    vm.dispose();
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
    const kept = world.kept()!;
    kept({ tick: 1, who: world.widgets[0]! });
    kept({ tick: 2, who: world.widgets[0]! });
    await tick();
    expect(vm.output()).toBe("tick 1 true\ntick 2 true\n");
    kept.release();
    kept({ tick: 3, who: world.widgets[0]! });
    await tick();
    expect(vm.output()).toBe("tick 1 true\ntick 2 true\n");
    vm.dispose();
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
    vm.dispose();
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
    const w = world.widgets[0]! as unknown as {
      ping: (a: { n: number }) => void;
      wheel: (a: { e: unknown; extra?: string }) => void;
    };
    w.ping({ n: 4 });
    world.fires.Click!({ at: { button: "left", x: 1, sender: world.widgets[0] } });
    w.wheel({ e: { button: "left", x: 0, sender: world.widgets[0], delta: 5 } });
    await tick();
    expect(vm.errors()).toEqual([]);
    expect(vm.output()).toBe("ping 4\nclick left true\nwheel 5 null\n");
    expect(() => w.ping({ n: 1.5 })).toThrow('RtWidget.Ping: arg "n" expected int');
    vm.dispose();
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
    vm.dispose();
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
    vm.dispose();
  });
});
