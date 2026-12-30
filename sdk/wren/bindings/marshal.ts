// The generic conversions a GENERATED host adapter (sdk/wren/generated/**/
// host.ts) uses between the binding layer's values and a TypeScript API's:
// nulls become undefined, a value's fields become an instance of its class,
// a host object becomes a handle instance and back, and bytes take the shape
// the API speaks. Knows no API: every function is keyed by the descriptor
// or the class it is handed.
//
// Pure (no DOM, no VFS): `Blob` is a web platform global both bun and the
// browser provide.

import {
  instanceClass,
  instanceOf,
  isA,
  type ClassDesc,
  type ClassImpl,
  type Instance,
} from "./define.ts";

/** All possible own fields of a source union. A field absent from the
 * current variant remains absent; adapters only convert the fields present. */
type VariantKeys<T> = T extends unknown ? keyof T : never;
export type VariantFields<T> = Pick<T, keyof T> & {
  [K in Exclude<VariantKeys<T>, keyof T>]?: T extends unknown
    ? K extends keyof T
      ? T[K]
      : never
    : never;
};

/** Snapshot a native value's own enumerable fields for the wire. Prototype
 * methods deliberately stay behind; the descriptor names the data fields. */
export function valueFields(value: object): Record<string, unknown> {
  return { ...value };
}

/** `null` (what an omitted optional arrives as) → `undefined` (what a
 *  TypeScript optional parameter means). */
export function opt<T>(value: T | null | undefined): T | undefined {
  return value ?? undefined;
}

/** A value's `undefined` → `null` (what the wire says for "none"). */
export function nul<T>(value: T | null | undefined): T | null {
  return value ?? null;
}

/** A record with its null fields dropped (`Compact<T>`). */
export type Compact<T> = {
  [K in keyof T as null extends T[K] ? never : undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as null extends T[K] ? K : undefined extends T[K] ? K : never]?: Exclude<
    T[K],
    null | undefined
  >;
};

/** An options record with every null field dropped, so each reads as
 *  absent (a TypeScript optional); required fields stay required. A record
 *  the program left out is itself absent, never one with no fields. */
export function compact<T extends object>(record: T): Compact<T>;
export function compact<T extends object>(record: T | null | undefined): Compact<T> | undefined;
export function compact<T extends object>(record: T | null | undefined): Compact<T> | undefined {
  if (record == null) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) if (v != null) out[k] = v;
  return out as Compact<T>;
}

/** A value narrowed to the literals a TypeScript API takes (`"inherit"`,
 *  a heading's `1 | 2 | … | 6`); anything else fails with the list. */
export function literal<const L extends readonly (string | number)[]>(
  value: string | number,
  options: L,
): L[number] {
  if (!options.includes(value))
    throw new Error(`Expected one of ${options.map((o) => JSON.stringify(o)).join(", ")}.`);
  return value as L[number];
}

/** A record that contains itself (a tree's nodes), as its TypeScript type:
 *  plain data, so Wren's nulls are dropped all the way down and nothing
 *  else is converted. The generator allows it only for such records. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- The generated recursive descriptor determines this output type after wire fields are admitted.
export function nested<T>(value: Record<string, unknown>): T {
  const strip = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(strip)
      : v !== null && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .filter(([, x]) => x != null)
              .map(([k, x]) => [k, strip(x)]),
          )
        : v;
  return strip(value) as T;
}

/** A string a template-literal type takes (`px-${string}`): it must start
 *  with `prefix`. */
export function prefixed<const P extends string>(value: string, prefix: P): `${P}${string}` {
  if (!value.startsWith(prefix))
    throw new Error(`Expected a name starting with ${JSON.stringify(prefix)}.`);
  return value as `${P}${string}`;
}

/** A union value (`Length`, `ThemeColor`) as the TypeScript union. It
 *  crosses as the Map of ONE variant — the value a script got from the API's
 *  own functions (`px(10)`, `accentColor(0.5)`) — which the generated class
 *  cannot narrow further: the union's variants share one Wren class. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- The generated variant descriptor determines the output union after its fields are admitted.
export function variant<T>(fields: object): T {
  return fields as T;
}

/** A value's fields as an instance of the TypeScript class it was generated
 *  from, so the API receives what it declares (its methods work). The class
 *  is a plain data class: its fields are its own properties. */
export function revive<C extends object>(
  // Only the prototype is used — no constructor runs — so a class whose
  // constructor is private (values made only by its statics) revives too.
  cls: { readonly prototype: C },
  fields: object,
): C {
  // One instance per fields object and class: the VM-thread bindings hand
  // the same fields object for the same value (local.ts), so what an API
  // keyed on the instance (a drawing backend's paint cache) is found again.
  // Values are immutable, so sharing the instance is safe.
  let byClass = revived.get(fields);
  if (!byClass) revived.set(fields, (byClass = new WeakMap()));
  let instance = byClass.get(cls.prototype) as C | undefined;
  if (!instance) {
    instance = Object.assign(Object.create(cls.prototype) as C, fields);
    byClass.set(cls.prototype, instance);
  }
  return instance;
}
const revived = new WeakMap<object, WeakMap<object, object>>();

/** The bytes a TypeScript API returned, as the binding layer carries them. */
export async function bytesOf(data: Blob | ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(await data.arrayBuffer());
}

/** Bytes from the script as a Blob (an API that stores a file). */
export function blobOf(bytes: Uint8Array): Blob {
  return new Blob([bytes.slice()]);
}

export interface HandleWrapper<C extends ClassDesc, O extends object> {
  /** The one handle instance for a host object (identity survives). */
  wrap(object: O): Instance<C>;
  /** The host object a handle instance stands for (checked at run time: a
   *  class that names itself types its instances by name only). */
  unwrap(instance: Instance<ClassDesc>): O;
  /** Whether `value` is a handle `unwrap` takes (an argument typed with a
   *  union of handle classes is told apart by this). */
  is(value: unknown): boolean;
  /** Run `fn` once, after `member` is next called on `object`'s handle (a
   *  block's reference released when its timer is cancelled). */
  after(this: void, object: O, member: string, fn: () => void): void;
}

/** One handle class's instances over the host objects they stand for.
 *  `build` gives the class's implementation for one object; it runs once
 *  per object. */
export function handleWrapper<C extends ClassDesc, O extends object>(
  desc: C,
  build: (object: O) => ClassImpl<C>,
): HandleWrapper<C, O> {
  const instances = new WeakMap<O, Instance<C>>();
  const objects = new WeakMap<object, O>();
  return {
    wrap(object) {
      let instance = instances.get(object);
      if (instance) return instance;
      // The members as built, not wrapped: a member with `after` hooks is
      // wrapped when the hook is added (`hook`), so a new handle costs its
      // build and nothing per method (a Repeater row makes three).
      instance = instanceOf(desc, build(object));
      instances.set(object, instance);
      objects.set(instance, object);
      instanceOfObject.set(object, instance);
      const byMember = hooks.get(object);
      if (byMember) for (const member of byMember.keys()) hook(instance, object, member);
      return instance;
    },
    unwrap(instance) {
      const object = objects.get(instance);
      if (!object) throw new Error(`Not a ${desc.name}.`);
      return object;
    },
    is: (value) => typeof value === "object" && value !== null && objects.has(value),
    after(object, member, fn) {
      let byMember = hooks.get(object);
      if (!byMember) {
        byMember = new Map();
        hooks.set(object, byMember);
      }
      const list = byMember.get(member) ?? [];
      list.push(fn);
      byMember.set(member, list);
      const instance = instanceOfObject.get(object);
      if (instance) hook(instance, object, member);
    },
  };
}

/** `after` hooks by host object and member, whichever wrapper (a class's
 *  own, or its most specific family's) made the object's handle. */
const hooks = new WeakMap<object, Map<string, (() => void)[]>>();
/** The handle each wrapped host object has. */
const instanceOfObject = new WeakMap<object, object>();
/** Members already wrapped to run their hooks. */
const hooked = new WeakSet();

function runHooks(object: object, member: string): void {
  const byMember = hooks.get(object);
  if (!byMember) return;
  const list = byMember.get(member);
  if (!list) return;
  byMember.delete(member);
  for (const fn of list) fn();
}

/** Wrap one member of `instance` so it runs `object`'s `after` hooks once
 *  it has been called (synchronously when the member is: a VM-thread call,
 *  local.ts, needs the answer now; the page's dispatch awaits either way).
 *  The instance gets a methods table of its own: a build may share one. */
function hook(instance: object, object: object, member: string): void {
  const target = instance as unknown as { methods: Record<string, (...args: never[]) => unknown> };
  const fn = target.methods[member];
  if (!fn || hooked.has(fn)) return;
  const wrapped = (...args: never[]) => {
    let result: unknown;
    try {
      result = fn(...args);
    } catch (error) {
      runHooks(object, member);
      throw error;
    }
    if (result instanceof Promise)
      return result.finally(() => {
        runHooks(object, member);
      });
    runHooks(object, member);
    return result;
  };
  hooked.add(wrapped);
  target.methods = { ...target.methods, [member]: wrapped };
}

/** The generated handle classes over TypeScript CLASSES, by prototype: one
 *  host object is one instance of the MOST specific generated class its
 *  prototype chain reaches, whichever wrapper meets it first (a Button a
 *  `Widget`-typed member returns is still a Button). */
const families = new Map<object, HandleWrapper<ClassDesc, object>>();
const classObjects = new WeakMap<object, object>();

/** A generated handle class over a TypeScript class (`ctor`), registered so
 *  its subclasses' objects wrap as themselves. `build` gives the members of
 *  one object: the class's own spread over its superclass's. */
export function handleClass<C extends ClassDesc, O extends object>(
  desc: C,
  // The class itself (its prototype): a protected constructor is fine.
  ctor: { readonly prototype: O },
  build: (object: O) => ClassImpl<C>,
): HandleWrapper<C, O> {
  const exact = handleWrapper(desc, build);
  families.set(ctor.prototype as object, exact as unknown as HandleWrapper<ClassDesc, object>);
  return {
    wrap(object) {
      // The nearest registered class up the prototype chain.
      let proto = Object.getPrototypeOf(object) as object | null;
      let family: HandleWrapper<ClassDesc, object> | undefined;
      while (proto && !(family = families.get(proto)))
        proto = Object.getPrototypeOf(proto) as object | null;
      const instance = (family ?? (exact as unknown as HandleWrapper<ClassDesc, object>)).wrap(
        object,
      );
      classObjects.set(instance, object);
      return instance as Instance<C>;
    },
    unwrap(instance) {
      const object = classObjects.get(instance);
      if (!object || !isA(instanceClass(instance), desc)) throw new Error(`Not a ${desc.name}.`);
      return object as O;
    },
    is: (value) =>
      typeof value === "object" &&
      value !== null &&
      classObjects.has(value) &&
      isA(instanceClass(value), desc),
    after: exact.after,
  };
}

/** Required union event members are checked after narrowing their variant. */
export function requiredEventField<T>(value: T | undefined, member: string): T {
  if (value === undefined) throw new Error(`Missing ${member} event field`);
  return value;
}
