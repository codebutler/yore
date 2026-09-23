// The four definers and the implementation contract they infer
// (docs/superpowers/plans/2026-09-23-wren-bindings-generation.md §5.1).
//
//   defineService — static members (VFS, Clipboard, Dialog, Timer…)
//   defineClass   — instance proxies over an opaque id (TimerHandle, controls)
//   defineValue   — plain-data shapes that cross as a Map (Date, Event…); a
//                   value may have host-backed statics (`Date.now()`)
//   defineEvent   — a bus topic and its payload
//
// A descriptor is a plain value: emit-wren.ts turns it into Wren source,
// dispatch.ts into the host method table, signatures.ts into the committed
// snapshot, model.ts into Help's member lists and Scribe's completions.
// `implement()` checks a host implementation against it member by member —
// a missing member, a wrong value type, a wrong return type, an event fired
// with the wrong fields or a setter on a read-only prop fails the typecheck
// (js/wren/bindings/impl.test.ts pins each case).
//
// Pure and DOM-free. A descriptor module must never import its `.host.ts`.

import type { ArgsOf, HostOf, Params, WrenType } from "./types.ts";

type Awaitable<T> = T | Promise<T>;

// ── Members ──────────────────────────────────────────────────────────────

export interface PropDesc<T extends WrenType = WrenType, RO extends boolean = boolean> {
  readonly kind: "prop";
  readonly type: T;
  readonly readOnly: RO;
  readonly description: string;
}

export interface MethodDesc<P extends Params = Params, R extends WrenType = WrenType> {
  readonly kind: "method";
  /** Declaration order is Wren's parameter order. Trailing optionals become
   *  shorter arity overloads (Wren dispatches on name + arity, never type). */
  readonly params: P;
  readonly returns: R;
  readonly description: string;
}

export interface EventDesc<A extends Params = Params> {
  readonly kind: "event";
  /** The fields a handler's block receives, in parameter order. */
  readonly args: A;
  readonly description: string;
}

export function prop<T extends WrenType, const RO extends boolean = false>(
  type: T,
  description: string,
  options?: { readonly readOnly?: RO },
): PropDesc<T, RO> {
  return { kind: "prop", type, readOnly: (options?.readOnly ?? false) as RO, description };
}

export function method<const P extends Params, R extends WrenType>(
  params: P,
  returns: R,
  description: string,
): MethodDesc<P, R> {
  return { kind: "method", params, returns, description };
}

export function event<const A extends Params>(args: A, description: string): EventDesc<A> {
  return { kind: "event", args, description };
}

// ── Descriptors ──────────────────────────────────────────────────────────

export interface ServiceDesc<
  M extends Readonly<Record<string, MethodDesc>> = Readonly<Record<string, MethodDesc>>,
> {
  readonly kind: "service";
  readonly name: string;
  /** Host method namespace: `<wire>.<member>`. Defaults to the lowercased name. */
  readonly wire: string;
  readonly description: string;
  readonly methods: M;
}

export interface ClassDesc<
  P extends Readonly<Record<string, PropDesc>> = Readonly<Record<string, PropDesc>>,
  M extends Readonly<Record<string, MethodDesc>> = Readonly<Record<string, MethodDesc>>,
  E extends Readonly<Record<string, EventDesc>> = Readonly<Record<string, EventDesc>>,
> {
  readonly kind: "class";
  readonly name: string;
  readonly wire: string;
  readonly description: string;
  readonly extends: ClassDesc | null;
  readonly props: P;
  readonly methods: M;
  readonly events: E;
}

export interface ValueDesc<
  F extends Params = Params,
  A extends Params = Params,
  S extends Readonly<Record<string, MethodDesc>> = Readonly<Record<string, MethodDesc>>,
> {
  readonly kind: "value";
  readonly name: string;
  /** Host method namespace of its statics: `<wire>.<member>`. */
  readonly wire: string;
  readonly description: string;
  readonly extends: ValueDesc | null;
  /** Fields declared here. */
  readonly fields: F;
  /** Inherited fields first, then these. */
  readonly allFields: A;
  /** Static methods on the value's class the host answers (`Date.now()`):
   *  how code gets a value it cannot build itself. Not inherited. */
  readonly statics: S;
}

export interface TopicDesc<P extends Params = Params> {
  readonly kind: "topic";
  readonly topic: string;
  readonly description: string;
  readonly payload: P;
}

export type AnyDesc = ServiceDesc | ClassDesc | ValueDesc | TopicDesc;

export function defineService<const M extends Readonly<Record<string, MethodDesc>>>(
  name: string,
  spec: { readonly description: string; readonly wire?: string; readonly methods: M },
): ServiceDesc<M> {
  return {
    kind: "service",
    name,
    wire: spec.wire ?? name.toLowerCase(),
    description: spec.description,
    methods: spec.methods,
  };
}

export function defineClass<
  const P extends Readonly<Record<string, PropDesc>> = {},
  const M extends Readonly<Record<string, MethodDesc>> = {},
  const E extends Readonly<Record<string, EventDesc>> = {},
  X extends ClassDesc | null = null,
>(
  name: string,
  spec: {
    readonly description: string;
    readonly wire?: string;
    readonly extends?: X;
    readonly props?: P;
    readonly methods?: M;
    readonly events?: E;
  },
): ClassDesc<P, M, E> & { readonly extends: X } {
  return {
    kind: "class",
    name,
    wire: spec.wire ?? name.toLowerCase(),
    description: spec.description,
    extends: (spec.extends ?? null) as X,
    props: (spec.props ?? {}) as P,
    methods: (spec.methods ?? {}) as M,
    events: (spec.events ?? {}) as E,
  };
}

type Merge<A, B> = {
  [K in keyof A | keyof B]: K extends keyof B ? B[K] : K extends keyof A ? A[K] : never;
};

export function defineValue<
  const F extends Params,
  X extends ValueDesc | null = null,
  const S extends Readonly<Record<string, MethodDesc>> = {},
>(
  name: string,
  spec: {
    readonly description: string;
    readonly extends?: X;
    readonly fields: F;
    readonly statics?: S;
    readonly wire?: string;
  },
): ValueDesc<F, X extends ValueDesc ? Merge<X["allFields"], F> : F, S> & {
  readonly extends: X;
} {
  const parent = spec.extends ?? null;
  return {
    kind: "value",
    name,
    wire: spec.wire ?? name.toLowerCase(),
    description: spec.description,
    extends: parent as X,
    fields: spec.fields,
    allFields: { ...parent?.allFields, ...spec.fields } as never,
    statics: (spec.statics ?? {}) as S,
  };
}

export function defineEvent<const P extends Params>(
  topic: string,
  spec: { readonly description: string; readonly payload: P },
): TopicDesc<P> {
  return { kind: "topic", topic, description: spec.description, payload: spec.payload };
}

// ── The inferred implementation contract ─────────────────────────────────

/** What the host returns for a declared return type. */
type ReturnOf<R> = R extends { readonly type: "void" } ? void : HostOf<R>;

type MethodImpl<D> =
  D extends MethodDesc<infer P, infer R> ? (args: ArgsOf<P>) => Awaitable<ReturnOf<R>> : never;

type PropImpl<D> =
  D extends PropDesc<infer T, infer RO>
    ? RO extends true
      ? { readonly get: () => Awaitable<HostOf<T>>; readonly set?: never }
      : {
          readonly get: () => Awaitable<HostOf<T>>;
          readonly set: (value: HostOf<T>) => Awaitable<void>;
        }
    : never;

/** Members declared on a class and every ancestor. `D` bounds the walk: the
 *  constraint `ClassDesc` itself has an unbounded `extends` chain. */
type Depth = [never, 0, 1, 2, 3, 4, 5, 6, 7];
type Parent<C> = C extends { readonly extends: infer X } ? X : null;
type AllProps<C, D extends number = 8> = [D] extends [never]
  ? {}
  : C extends ClassDesc<infer P>
    ? (Parent<C> extends ClassDesc ? AllProps<Parent<C>, Depth[D]> : {}) & P
    : {};
type AllMethods<C, D extends number = 8> = [D] extends [never]
  ? {}
  : C extends ClassDesc<Readonly<Record<string, PropDesc>>, infer M>
    ? (Parent<C> extends ClassDesc ? AllMethods<Parent<C>, Depth[D]> : {}) & M
    : {};
type AllEvents<C, D extends number = 8> = [D] extends [never]
  ? {}
  : C extends ClassDesc<
        Readonly<Record<string, PropDesc>>,
        Readonly<Record<string, MethodDesc>>,
        infer E
      >
    ? (Parent<C> extends ClassDesc ? AllEvents<Parent<C>, Depth[D]> : {}) & E
    : {};

/** `fire.Click({})`, `fire.MouseDown({ button, x, y })`. */
export type Fire<E> = {
  readonly [K in keyof E]: E[K] extends EventDesc<infer A> ? (args: ArgsOf<A>) => void : never;
};

/** A service's host implementation: one function per method. */
export type ServiceImpl<S extends ServiceDesc> = {
  readonly [K in keyof S["methods"]]: MethodImpl<S["methods"][K]>;
};

/** A value's statics' host implementation: one function per static. */
export type StaticsImpl<V extends ValueDesc> = {
  readonly [K in keyof V["statics"]]: MethodImpl<V["statics"][K]>;
};

/** An instance's host implementation. `wire` runs once, when the instance
 *  first crosses into a VM, and may return an unwire for that VM's dispose. */
export type ClassImpl<C extends ClassDesc> = {
  readonly props: { readonly [K in keyof AllProps<C>]: PropImpl<AllProps<C>[K]> };
  readonly methods: { readonly [K in keyof AllMethods<C>]: MethodImpl<AllMethods<C>[K]> };
} & ([keyof AllEvents<C>] extends [never]
  ? { readonly wire?: never }
  : { readonly wire: (fire: Fire<AllEvents<C>>) => void | (() => void) });

const INSTANCE: unique symbol = Symbol("wren-binding-instance");

/** A host object a `t.handle(C)` value carries. */
export type Instance<C extends ClassDesc> = ClassImpl<C> & { readonly [INSTANCE]: C };

/** A service descriptor bound to its host implementation — or a value
 *  descriptor bound to its statics' (they dispatch the same way). */
export interface ServiceBinding<S extends ServiceDesc | ValueDesc = ServiceDesc | ValueDesc> {
  readonly desc: S;
  readonly impl: S extends ServiceDesc
    ? Partial<ServiceImpl<S>>
    : S extends ValueDesc
      ? Partial<StaticsImpl<S>>
      : never;
}

/** What `implement` takes for a descriptor. */
export type ImplOf<D> = D extends ServiceDesc
  ? ServiceImpl<D>
  : D extends ClassDesc
    ? ClassImpl<D>
    : D extends ValueDesc
      ? StaticsImpl<D>
      : never;

/** Bind a service (or a value's statics) to its full implementation, or
 *  make one class instance. One conditional signature (not overloads), so a
 *  mistake is reported at the member that is wrong. */
export function implement<D extends ServiceDesc | ClassDesc | ValueDesc>(
  desc: D,
  impl: ImplOf<D>,
): D extends ServiceDesc | ValueDesc
  ? ServiceBinding<D>
  : D extends ClassDesc
    ? Instance<D>
    : never {
  if (desc.kind === "service" || desc.kind === "value") return { desc, impl } as never;
  return Object.assign(Object.create(null), impl, { [INSTANCE]: desc }) as never;
}

/** A test double: a service with only the members a test exercises. The
 *  rest keep whatever implementation the VM already has. */
export function stub<S extends ServiceDesc | ValueDesc>(
  desc: S,
  impl: ServiceBinding<S>["impl"],
): ServiceBinding<S> {
  return { desc, impl } as ServiceBinding<S>;
}

/** The class an instance was implemented for, or null for any other value. */
export function instanceClass(value: unknown): ClassDesc | null {
  if (typeof value !== "object" || value === null) return null;
  return (value as { [INSTANCE]?: ClassDesc })[INSTANCE] ?? null;
}

/** `desc` or one of its subclasses. */
export function isA(desc: ClassDesc | null, ancestor: { readonly name: string }): boolean {
  for (let d = desc; d; d = d.extends) if (d === ancestor || d.name === ancestor.name) return true;
  return false;
}
