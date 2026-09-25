// The generic conversions a GENERATED host adapter (sdk/wren/generated/**/
// host.ts) uses between the binding layer's values and a TypeScript API's:
// nulls become undefined, a value's fields become an instance of its class,
// a host object becomes a handle instance and back, and bytes take the shape
// the API speaks. Knows no API: every function is keyed by the descriptor
// or the class it is handed.
//
// Pure (no DOM, no VFS): `Blob` is a web platform global both bun and the
// browser provide.

import { instanceOf, type ClassDesc, type ClassImpl, type Instance } from "./define.ts";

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
 *  absent (a TypeScript optional); required fields stay required. */
export function compact<T extends object>(record: T | null | undefined): Compact<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record ?? {})) if (v != null) out[k] = v;
  return out as Compact<T>;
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
  return Object.assign(Object.create(cls.prototype) as C, fields);
}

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
  /** The host object a handle instance stands for. */
  unwrap(instance: Instance<C>): O;
  /** Run `fn` once, after `member` is next called on `object`'s handle (a
   *  block's reference released when its timer is cancelled). */
  after(object: O, member: string, fn: () => void): void;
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
  const hooks = new WeakMap<O, Map<string, (() => void)[]>>();
  const runHooks = (object: O, member: string) => {
    const byMember = hooks.get(object);
    const list = byMember?.get(member);
    if (!list) return;
    byMember!.delete(member);
    for (const fn of list) fn();
  };
  return {
    wrap(object) {
      let instance = instances.get(object);
      if (instance) return instance;
      const impl = build(object) as unknown as {
        props: object;
        methods: Record<string, (...args: never[]) => unknown>;
      };
      const methods: Record<string, (...args: never[]) => unknown> = {};
      for (const [name, fn] of Object.entries(impl.methods)) {
        methods[name] = async (...args: never[]) => {
          try {
            return await fn(...args);
          } finally {
            runHooks(object, name);
          }
        };
      }
      instance = instanceOf(desc, { ...impl, methods });
      instances.set(object, instance);
      objects.set(instance, object);
      return instance;
    },
    unwrap(instance) {
      const object = objects.get(instance);
      if (!object) throw new Error(`Not a ${desc.name}.`);
      return object;
    },
    after(object, member, fn) {
      let byMember = hooks.get(object);
      if (!byMember) hooks.set(object, (byMember = new Map()));
      const list = byMember.get(member) ?? [];
      list.push(fn);
      byMember.set(member, list);
    },
  };
}
