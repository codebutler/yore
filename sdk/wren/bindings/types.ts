// The Wren binding vocabulary: `t.*` type values for descriptor params, props,
// fields and returns (docs/superpowers/plans/2026-09-23-wren-bindings-generation.md
// §3, §5.1). Every value is a plain `TypeSpec` from the scripting dictionary,
// so the host validates wire values with the same `validateArgs` the manifest
// verbs use. The `__host` field never exists at runtime: it carries the
// host-side TypeScript type, which `Impl` (define.ts) reads to check an
// implementation member by member.
//
// Pure and DOM-free: descriptor modules import this under `bun test`.

import type { TypeSpec } from "../../system/scripting/dictionary.ts";
import type { JsonValue } from "../../std/json-value.ts";
import type { ClassDesc, EventCoalesce, Instance, ValueDesc } from "./define.ts";

export type WrenKind =
  | "string"
  | "text"
  | "int"
  | "num"
  | "bool"
  | "any"
  | "void"
  | "bytes"
  | "path"
  | "enum"
  | "list"
  | "record"
  | "handle"
  | "value"
  | "fn"
  | "oneOf";

/** A binding type. `V` is the value the HOST sees (after unmarshalling). */
export interface WrenType<V = unknown> extends TypeSpec {
  readonly type: WrenKind;
  readonly of?: WrenType;
  readonly fields?: Readonly<Record<string, WrenType>>;
  readonly anyOf?: readonly WrenType[];
  /** `handle`/`value`: the class the value belongs to. */
  readonly cls?: { readonly name: string; readonly kind: "class" | "value" };
  /** `fn`: the block's parameters, in call order. */
  readonly params?: Readonly<Record<string, WrenType>>;
  /** `fn`: merge calls of a waiting block, keeping the newest arguments. */
  readonly coalesce?: EventCoalesce;
  /** The only values the member takes (`t.literals`): type information for
   *  the editor. The host's adapter narrows to them; the wire is `type`'s. */
  readonly literals?: readonly (string | number)[];
  /** The class's type parameter this is (`t.typeParam`): a sample's
   *  `source` is its `T`. The wire is `type`'s, the parameter's bound. */
  readonly param?: string;
  /** A record's name (T9): its TypeScript interface's, which Wren's
   *  notation writes it by (`record MessageBoxOptions { … }`). */
  readonly recordName?: string;
  /** What a value that follows changes gives (`t.follows`): a std/signal
   *  Signal or Computed of it, or a block returning it. Type information
   *  for the editor; the wire is `type`'s (any). */
  readonly follows?: WrenType;
  /** With `follows`: the `follows` value itself is taken too (`t.follows(of,
   *  { orValue: true })`, a list's `items(source)`). */
  readonly orValue?: true;
  /** A std/signal Signal holding `cell` (`t.cell`): a cell a `link` writes
   *  back to. Type information for the editor; the wire is `type`'s (any). */
  readonly cell?: WrenType;
  /** Phantom: never set. */
  readonly __host?: V;
}

/** Named parameters or fields, in declaration order. */
export type Params = Readonly<Record<string, WrenType>>;

/** Descriptor metadata required when lowering a class-backed value. */
export function requiredTypeClass(type: WrenType): NonNullable<WrenType["cls"]> {
  if (!type.cls) throw new TypeError(`Wren ${type.type} descriptor is missing its class`);
  return type.cls;
}

/** Lists and homogeneous records must describe the values they contain. */
export function requiredElementType(type: WrenType): WrenType {
  if (!type.of) throw new TypeError(`Wren ${type.type} descriptor is missing its element type`);
  return type.of;
}

/** The host-side value of a binding type. */
export type HostOf<T> = T extends WrenType<infer V> ? V : never;

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** Keys the host may find absent: optional without a default. */
type OptionalKeys<P> = {
  [K in keyof P]: P[K] extends { readonly optional: true }
    ? P[K] extends { readonly default: unknown }
      ? never
      : K
    : never;
}[keyof P];

/** A params/fields record as the host sees it: optional keys may be absent. */
export type ArgsOf<P> = Simplify<
  { -readonly [K in Exclude<keyof P, OptionalKeys<P>>]: HostOf<P[K]> } & {
    -readonly [K in OptionalKeys<P>]?: HostOf<P[K]>;
  }
>;

/** A Wren block the host can call. Arguments go in declaration order; the
 *  call is queued behind whatever the VM is running. `release` drops the
 *  VM-side reference once the host will never call it again. */
export type WrenCallback<A> = ((args: A) => void) & { readonly release: () => void };

const scalar = <V, K extends WrenKind>(type: K) => ({ type }) as WrenType<V> & { readonly type: K };

export const t = {
  string: scalar<string, "string">("string"),
  int: scalar<number, "int">("int"),
  num: scalar<number, "num">("num"),
  bool: scalar<boolean, "bool">("bool"),
  /** Any value JSON can carry (a Map, List, String, Num, Bool or null). */
  any: scalar<JsonValue, "any">("any"),
  void: scalar<ReturnType<() => void>, "void">("void"),
  /** Raw bytes: a Wren String on the VM side, a Uint8Array on the host. A
   *  member with a bytes param or return rides `Host.callBin`. */
  bytes: scalar<Uint8Array, "bytes">("bytes"),
  /** Any value, taken as text: the host gets a String (`String(value)` of
   *  what crossed; null is ""), so `label.text = 42` shows 42. It reads
   *  back as a String. */
  text: scalar<string, "text">("text"),
  /** An absolute VFS path. */
  path: scalar<string, "path">("path"),

  enum<const O extends readonly [string, string, ...string[]]>(
    options: O,
  ): WrenType<O[number]> & { readonly type: "enum"; readonly options: O } {
    return { type: "enum", options };
  },

  list<T extends WrenType>(
    of: T,
  ): WrenType<HostOf<T>[]> & { readonly type: "list"; readonly of: T } {
    return { type: "list", of };
  },

  /** A Map. With `fields`, the declared keys are checked; without, any Map. */
  record<const F extends Params = never>(
    fields?: F,
    name?: string,
  ): WrenType<[F] extends [never] ? Record<string, unknown> : ArgsOf<F>> & {
    readonly type: "record";
  } {
    const named = name ? { recordName: name } : {};
    return fields ? { type: "record", fields, ...named } : { type: "record", ...named };
  },

  /** A Map whose keys are Strings and whose values are all `of` (a scalar):
   *  request headers. A record with no declared fields and a value type. */
  map<T extends WrenType>(
    of: T,
  ): WrenType<Record<string, HostOf<T>>> & { readonly type: "record"; readonly of: T } {
    return { type: "record", of };
  },

  /** An instance proxy (`defineClass`). Crosses as an opaque id; the VM keeps
   *  one proxy per id, so identity survives the round trip. */
  handle<C extends ClassDesc>(cls: C): WrenType<Instance<C>> & { readonly type: "handle" } {
    return { type: "handle", cls };
  },

  /** A `defineValue` shape: crosses as a plain Map, a class on the VM side.
   *  Its fields are read when a value crosses, not now: a value's stand-in
   *  (one that names itself, or a value it names) is bound to the real
   *  shape after both are defined (`bindShape`). */
  value<C extends ValueDesc>(
    cls: C,
  ): WrenType<ArgsOf<C["allFields"]>> & { readonly type: "value" } {
    return Object.defineProperty({ type: "value", cls }, "fields", {
      get: () => cls.allFields,
      enumerable: true,
    }) as never;
  },

  /** A Wren block. It never leaves the VM: the generated code keeps it in
   *  `Callbacks_` and sends the id; the host gets a `WrenCallback`. */
  fn<const P extends Params>(
    params: P,
    options?: { readonly coalesce?: EventCoalesce },
  ): WrenType<WrenCallback<ArgsOf<P>>> & { readonly type: "fn"; readonly params: P } {
    return { type: "fn", params, ...options };
  },

  /** Several shapes in one parameter, told apart by their Wren class (Wren
   *  cannot overload on type). Use only where arity cannot disambiguate.
   *  Handles of different classes may be alternatives (an event's sender:
   *  a control, a form or a menu item). */
  oneOf<const A extends readonly [WrenType, WrenType, ...WrenType[]]>(
    ...anyOf: A
  ): WrenType<HostOf<A[number]>> & { readonly type: "oneOf" } {
    return { type: "oneOf", anyOf };
  },

  /** May be omitted (a trailing param gets a shorter arity overload) or null. */
  optional<T extends WrenType>(
    of: T,
  ): WrenType<HostOf<T> | null> & Omit<T, "__host" | "optional"> & { readonly optional: true } {
    return extend(of, { optional: true }) as never;
  },

  /** Only these values (`1 | 2 | … | 6`, a lone `"auto"` beside a
   *  number): `of` on the wire, the literals for the editor's types. */
  literals<T extends WrenType>(of: T, values: readonly (string | number)[]): T {
    return { ...of, literals: values };
  },

  /** The class's type parameter `name` (`source as T` in
   *  `PressSample(of T as Widget)`): `of` — its bound — on the wire. */
  typeParam<T extends WrenType>(name: string, of: T): T {
    return { ...of, param: name };
  },

  /** A value that follows changes to an `of` (`bindText(signal)`,
   *  `each(items)`): a Signal or Computed of it, or a block giving it.
   *  Any value on the wire; the VM member reads it. `orValue` takes an
   *  `of` itself too (a list's `items(source)` reads a bare List). */
  follows(of: WrenType, options?: { readonly orValue?: true }): WrenType {
    return options?.orValue
      ? { type: "any", follows: of, orValue: true }
      : { type: "any", follows: of };
  },

  /** A cell: a std/signal Signal holding an `of`, which a two-way link
   *  (`linkChecked(cell)`) writes back to. Any value on the wire; the VM
   *  member reads it and refuses anything but a Signal. */
  cell(of: WrenType): WrenType {
    return { type: "any", cell: of };
  },

  /** Optional, and the host sees `value` when it is omitted or null. */
  default<T extends WrenType>(
    of: T,
    value: HostOf<T>,
  ): WrenType<HostOf<T>> &
    Omit<T, "__host" | "optional"> & { readonly optional: true; readonly default: HostOf<T> } {
    return extend(of, { optional: true, default: value }) as never;
  },
};

/** `of` with `extra` set, its accessors kept as accessors (a lazy
 *  `t.value`'s class is not read until the type is used). */
function extend(of: object, extra: object): object {
  return Object.assign(Object.defineProperties({}, Object.getOwnPropertyDescriptors(of)), extra);
}

/** The Wren class a value of this type is an instance of (for `Ensure`). */
export function wrenClassName(type: WrenType): string | null {
  switch (type.type) {
    case "string":
    case "path":
    case "bytes":
    case "enum":
      return "String";
    case "text":
      return null;
    case "int":
    case "num":
      return "Num";
    case "bool":
      return "Bool";
    case "list":
      return "List";
    case "record":
      return "Map";
    case "fn":
      return "Fn";
    case "handle":
    case "value":
      return requiredTypeClass(type).name;
    default:
      return null;
  }
}

/** A short human spelling for signatures and completion details. */
export function typeLabel(type: WrenType): string {
  const base = ((): string => {
    switch (type.type) {
      case "enum":
        return (type.options ?? []).map((o) => JSON.stringify(o)).join(" | ");
      case "list":
        return `List<${typeLabel(requiredElementType(type))}>`;
      case "record":
        return type.fields
          ? `{${Object.entries(type.fields)
              .map(([k, f]) => `${k}: ${typeLabel(f)}`)
              .join(", ")}}`
          : type.of
            ? `Map<${typeLabel(type.of)}>`
            : "Map";
      case "handle":
      case "value":
        return requiredTypeClass(type).name;
      case "fn":
        return `Fn(${Object.keys(type.params ?? {}).join(", ")})`;
      case "oneOf":
        return (type.anyOf ?? []).map(typeLabel).join(" | ");
      default:
        return type.type;
    }
  })();
  if (!type.optional) return base;
  const def = type.default === undefined ? "" : ` = ${JSON.stringify(type.default)}`;
  return type.type === "oneOf" || type.type === "enum" ? `(${base})?${def}` : `${base}?${def}`;
}

/** Does a value of this type cross a local call as its own slot? */
export function localSlot(type: WrenType): "scalar" | "bytes" | "value" | "handle" | "json" {
  switch (type.type) {
    case "bytes":
      return "bytes";
    case "string":
    case "path":
    case "int":
    case "num":
    case "bool":
    case "enum":
      return "scalar";
    case "value":
      return "value";
    case "handle":
      return "handle";
    default:
      return "json";
  }
}
