// PROOF OF CONCEPT for docs/superpowers/plans/2026-09-23-wren-bindings-generation.md.
// Not product code. Settles two questions the plan depends on:
//
//   1. Can a plain descriptor VALUE (no decorators, no build step) drive
//      TypeScript inference hard enough that the host-side implementation of
//      a binding is checked member-by-member (missing prop, wrong value type,
//      wrong method arity/return) under the root tsconfig's `strict`?
//   2. Does the Wren class emitted from that same descriptor compile and
//      round-trip through the generic `Host.callJSON` bridge on the REAL VM
//      (wren.wasm under bun test), with arity-overloaded optionals?
//
// This file is the DSL + the type-level assertions (each `@ts-expect-error` fails
// the typecheck if inference stops catching that mistake). The executed half is
// wren-bindings-descriptor.poc.test.ts.
//
// Type: bun --bun tsc --ignoreConfig --noEmit --strict --target es2022 --module es2022 \
//         --moduleResolution bundler --allowImportingTsExtensions --skipLibCheck \
//         --lib es2022 scripts/poc/wren-bindings-descriptor.poc.ts
// Run:  bun test scripts/poc/wren-bindings-descriptor.poc.test.ts

// ── 1. The descriptor vocabulary (what the plan calls `t.*`) ──────────────

type ScalarKind = "string" | "number" | "boolean" | "color";
interface Scalar<K extends ScalarKind, Opt extends boolean = false> {
  readonly kind: K;
  readonly optional: Opt;
}
export const t = {
  string: { kind: "string", optional: false } as Scalar<"string">,
  number: { kind: "number", optional: false } as Scalar<"number">,
  boolean: { kind: "boolean", optional: false } as Scalar<"boolean">,
  color: { kind: "color", optional: false } as Scalar<"color">,
  void: { kind: "void" } as const,
  optional<K extends ScalarKind>(s: Scalar<K>): Scalar<K, true> {
    return { ...s, optional: true };
  },
};
type AnyScalar = Scalar<ScalarKind, boolean>;
type AnyType = AnyScalar | typeof t.void;

type ValueOf<T> =
  T extends Scalar<infer K, infer Opt>
    ?
        | (K extends "string"
            ? string
            : K extends "number"
              ? number
              : K extends "boolean"
                ? boolean
                : string | null)
        | (Opt extends true ? undefined : never)
    : T extends typeof t.void
      ? void
      : never;

interface PropDesc<T extends AnyScalar = AnyScalar, RO extends boolean = boolean> {
  readonly type: T;
  readonly readOnly: RO;
  readonly description: string;
}
interface MethodDesc<
  P extends Readonly<Record<string, AnyScalar>> = Readonly<Record<string, AnyScalar>>,
  R extends AnyType = AnyType,
> {
  /** Parameter order is declaration order; trailing optionals become arity overloads. */
  readonly params: P;
  readonly returns: R;
  readonly description: string;
}
interface EventDesc<
  A extends Readonly<Record<string, AnyScalar>> = Readonly<Record<string, AnyScalar>>,
> {
  readonly args: A;
  readonly description: string;
}
interface ClassDesc {
  readonly name: string;
  readonly props: Readonly<Record<string, PropDesc>>;
  readonly methods: Readonly<Record<string, MethodDesc>>;
  readonly events: Readonly<Record<string, EventDesc>>;
}

const prop = <T extends AnyScalar, RO extends boolean = false>(
  type: T,
  description: string,
  readOnly?: RO,
): PropDesc<T, RO> => ({ type, readOnly: (readOnly ?? false) as RO, description });
const method = <P extends Readonly<Record<string, AnyScalar>>, R extends AnyType>(
  params: P,
  returns: R,
  description: string,
): MethodDesc<P, R> => ({ params, returns, description });
const event = <A extends Readonly<Record<string, AnyScalar>>>(
  args: A,
  description: string,
): EventDesc<A> => ({ args, description });
export const defineClass = <const C extends ClassDesc>(c: C): C => c;

// ── 2. The inferred host-side contract ────────────────────────────────────

type ArgsOf<P extends Readonly<Record<string, AnyScalar>>> = { [K in keyof P]: ValueOf<P[K]> };
type Impl<C extends ClassDesc> = {
  readonly props: {
    [K in keyof C["props"]]: C["props"][K] extends PropDesc<infer T, infer RO>
      ? RO extends true
        ? { get(): ValueOf<T> }
        : { get(): ValueOf<T>; set(value: ValueOf<T>): void }
      : never;
  };
  readonly methods: {
    [K in keyof C["methods"]]: C["methods"][K] extends MethodDesc<infer P, infer R>
      ? (args: ArgsOf<P>) => ValueOf<R>
      : never;
  };
  /** Wired by the host: `fire.Click({})`, `fire.MouseDown({ button, x, y })`. */
  readonly wire: (fire: {
    [K in keyof C["events"]]: (args: ArgsOf<C["events"][K]["args"]>) => void;
  }) => void;
};
export const implement = <C extends ClassDesc>(_c: C, impl: Impl<C>): Impl<C> => impl;

// ── 3. One binding, before/after shape from the plan ──────────────────────

export const Button = defineClass({
  name: "Button",
  props: {
    name: prop(t.string, "The identifier code uses for this control.", true),
    caption: prop(t.string, "The text on the button."),
    enabled: prop(t.boolean, "Whether the control responds to the user."),
    backColor: prop(t.color, "Background colour; null follows the theme."),
  },
  methods: {
    setFocus: method({}, t.void, "Gives the control the keyboard focus."),
    move: method(
      { left: t.number, top: t.number, width: t.optional(t.number), height: t.optional(t.number) },
      t.void,
      "Moves (and optionally resizes) the control.",
    ),
    describe: method({ prefix: t.string }, t.string, "A string for the test to check."),
  },
  events: {
    Click: event({}, "The button was clicked."),
    MouseDown: event({ button: t.number, x: t.number, y: t.number }, "A mouse button went down."),
  },
});

// Type-level evidence. Each @ts-expect-error line FAILS the typecheck if the
// inference stops catching that mistake.
const okImpl = implement(Button, {
  props: {
    name: { get: () => "Button1" },
    caption: { get: () => "OK", set: (_v: string) => {} },
    enabled: { get: () => true, set: (_v: boolean) => {} },
    backColor: { get: () => null, set: (_v: string | null) => {} },
  },
  methods: {
    setFocus: () => {},
    move: ({ left, top, width }) => {
      void (left + top + (width ?? 0));
    },
    describe: ({ prefix }) => prefix + "!",
  },
  wire: (fire) => {
    fire.Click({});
    fire.MouseDown({ button: 1, x: 2, y: 3 });
  },
});
implement(Button, {
  ...okImpl,
  // @ts-expect-error — `caption` is missing.
  props: {
    name: okImpl.props.name,
    enabled: okImpl.props.enabled,
    backColor: okImpl.props.backColor,
  },
});
implement(Button, {
  ...okImpl,
  // @ts-expect-error — `enabled.set` takes a boolean, not a string.
  props: { ...okImpl.props, enabled: { get: () => true, set: (_v: string) => {} } },
});
implement(Button, {
  ...okImpl,
  // @ts-expect-error — `describe` must return a string.
  methods: { ...okImpl.methods, describe: () => 42 },
});
implement(Button, {
  ...okImpl,
  wire: (fire) => {
    // @ts-expect-error — MouseDown needs its three numbers.
    fire.MouseDown({ button: 1 });
  },
});
implement(Button, {
  ...okImpl,
  // @ts-expect-error — `name` is read-only: an Impl may not offer a setter.
  props: { ...okImpl.props, name: { get: () => "x", set: (_v: string) => {} } },
});

// ── 4. Wren emission + generic dispatch (the runtime half of option b/c) ───

/** A Wren class over the generic bridge. Trailing optional params become
 *  Wren's arity overloads (`move(left, top)` and `move(left, top, width, height)`),
 *  since Wren dispatches by name+arity and never by type. */
export function wrenClass(c: ClassDesc): string {
  const lines = [`class ${c.name} {`, `  construct new_(id) { _id = id }`, `  id_ { _id }`];
  for (const [key, p] of Object.entries(c.props)) {
    lines.push(`  ${key} { Host.callJSON("poc.get", [_id, "${key}"]) }`);
    if (!p.readOnly)
      lines.push(`  ${key}=(value) { Host.callJSON("poc.set", [_id, "${key}", value]) }`);
  }
  for (const [name, m] of Object.entries(c.methods)) {
    const names = Object.keys(m.params);
    const required = names.filter((n) => !m.params[n]!.optional).length;
    for (let arity = required; arity <= names.length; arity++) {
      const ps = names.slice(0, arity);
      // Optionals arrive as null; the host fills defaults.
      const argList = names.map((n, i) => (i < arity ? n : "null")).join(", ");
      lines.push(
        `  ${name}(${ps.join(", ")}) { Host.callJSON("poc.call", [_id, "${name}", [${argList}]]) }`,
      );
    }
  }
  lines.push("}");
  return lines.join("\n");
}

/** One generic dispatcher for every class: no per-property switch. */
type ErasedImpl = {
  readonly props: Readonly<Record<string, { get(): unknown; set?(value: unknown): void }>>;
  readonly methods: Readonly<Record<string, (args: Record<string, unknown>) => unknown>>;
};
export function dispatcher<C extends ClassDesc>(c: C, typed: Impl<C>) {
  // The erased view is the dispatcher's business only; callers stay typed.
  const impl = typed as unknown as ErasedImpl;
  return {
    "poc.get": (json: string) => {
      const [, key] = JSON.parse(json) as [string, string];
      const p = impl.props[key];
      if (!p) throw new Error(`${c.name} has no property ${key}.`);
      return JSON.stringify(p.get());
    },
    "poc.set": (json: string) => {
      const [, key, value] = JSON.parse(json) as [string, string, unknown];
      const desc = c.props[key];
      const p = impl.props[key];
      if (!desc || !p) throw new Error(`${c.name} has no property ${key}.`);
      if (desc.readOnly || !p.set) throw new Error(`${c.name}.${key} is read-only.`);
      if (typeof value !== desc.type.kind && desc.type.kind !== "color")
        throw new Error(`${c.name}.${key} must be a ${desc.type.kind}.`);
      p.set(value);
      return "null";
    },
    "poc.call": (json: string) => {
      const [, name, list] = JSON.parse(json) as [string, string, unknown[]];
      const desc = c.methods[name];
      const fn = impl.methods[name];
      if (!desc || !fn) throw new Error(`${c.name} has no method ${name}.`);
      const args: Record<string, unknown> = {};
      Object.keys(desc.params).forEach((k, i) => {
        args[k] = list[i] ?? undefined;
      });
      return JSON.stringify(fn(args) ?? null);
    },
  };
}
