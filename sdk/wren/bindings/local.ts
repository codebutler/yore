import { propertyAt } from "../../std/record.ts";
// The VM-thread half of the bindings: answers `LocalHost_.local(wire, …)`
// for `@wren-thread vm` modules, synchronously, in whichever thread runs the
// VM (the program's worker, or the page for a main-thread VM). emit-wren.ts
// sends each argument as one typed slot (`localSlot`); this decodes by the
// same descriptor types and calls the same generated adapters dispatch.ts
// does, so a member means the same whichever thread answers it.
//
// Identity is kept on purpose, because drawing leans on it: a value's
// encoded text maps to ONE parsed fields object (a bounded cache), and
// `revive` maps one fields object to one TypeScript instance, so a Paint a
// script reuses reaches the drawing backend as the same object every frame
// and whatever the backend built for it (a CanvasKit paint) is found again.
//
// Objects a member makes (a VM-thread handle class) live in a table here
// under a numeric id; each proxy Wren holds counts once, and its
// LocalRef_'s finalizer releases it (`release`).
//
// Pure: no DOM, no page services.

import { ctorList, type Caller, type ClassDesc, type ServiceBinding } from "./define.ts";
import type { LocalValue } from "../types.ts";
import { requiredElementType, localSlot, type Params, type WrenType } from "./types.ts";

/** How many distinct encoded values stay parsed. */
const WIRE_CACHE = 512;

type Member = {
  /** The receiver the first argument after the wire is: none, a value's
   *  encoded fields, or a VM-thread object's id. */
  readonly self: "none" | "value" | "handle";
  readonly params: readonly (readonly [string, WrenType])[];
  readonly returns: WrenType;
  readonly run: (self: unknown, args: Record<string, unknown>) => unknown;
};

type Erased = {
  readonly props?: Record<string, { get(): unknown; set?(value: unknown): unknown }>;
  readonly methods?: Record<string, (args: Record<string, unknown>, caller: Caller) => unknown>;
};

export interface LocalBindings {
  /** Answer one `LocalHost_.local` call: `args[0]` is the member's wire. */
  call(args: readonly LocalValue[]): LocalValue;
  /** The slots of member `wire` that carry raw bytes, counting the wire
   *  and the receiver (wren_host.c copies those instead of decoding text). */
  binary(wire: string): readonly number[] | null;
  /** A LocalRef_ holding `id` was collected. */
  release(id: number): void;
  /** Bind more services (a module loaded on its first call). */
  add(services: readonly ServiceBinding[]): void;
}

/** A caller for VM-thread members: they have no window or program. The
 *  generator refuses caller-supplied parameters on them, so reading one is
 *  a bug, reported as such. */
const NO_CALLER = new Proxy({} as Caller, {
  get(_t, key) {
    throw new Error(`wren bindings: a VM-thread member read the caller's ${String(key)}.`);
  },
});

export function bindLocal(services: readonly ServiceBinding[]): LocalBindings {
  const members = new Map<string, Member>();
  const binarySlots = new Map<string, readonly number[] | null>();
  const wires = new Map<string, unknown>();
  const objects = new Map<number, { instance: object; refs: number }>();
  const ids = new Map<object, number>();
  let nextId = 0;

  const add = (wire: string, member: Member) => {
    if (members.has(wire)) throw new Error(`wren bindings: two bindings claim ${wire}.`);
    members.set(wire, member);
  };
  const ordered = (params: Params) => Object.entries(params) as [string, WrenType][];

  // ── Decoding ───────────────────────────────────────────────────────────

  /** One parsed fields object per encoded value (most recently used kept). */
  function fields(text: string): unknown {
    const had = wires.get(text);
    if (had !== undefined) {
      wires.delete(text);
      wires.set(text, had);
      return had;
    }
    const parsed: unknown = JSON.parse(text);
    wires.set(text, parsed);
    if (wires.size > WIRE_CACHE) {
      const first = wires.keys().next();
      if (!first.done) wires.delete(first.value);
    }
    return parsed;
  }

  function object(id: unknown, where: string): object {
    const entry = typeof id === "number" ? objects.get(id) : undefined;
    if (!entry) throw new Error(`${where}: that object no longer exists.`);
    return entry.instance;
  }

  function decode(value: LocalValue, type: WrenType, where: string): unknown {
    if (value == null) return null;
    switch (localSlot(type)) {
      case "scalar":
        return value;
      case "bytes":
        if (!(value instanceof Uint8Array)) throw new Error(`${where}: expected bytes.`);
        return value;
      case "value":
        return fields(String(value));
      case "handle":
        return object(value, where);
      case "json":
        return bytesIn(JSON.parse(String(value)), type);
    }
  }

  /** Bytes inside a record or list cross as text, one character per byte
   *  (emit-wren.ts's `Refs_.byteText`): back to bytes, by the type, as the
   *  page's dispatcher does (dispatch.ts `fromWire`). */
  function bytesIn(value: unknown, type: WrenType): unknown {
    if (value == null) return value;
    switch (type.type) {
      case "bytes": {
        if (value instanceof Uint8Array || typeof value !== "string") return value;
        const out = new Uint8Array(value.length);
        for (let i = 0; i < value.length; i++) out[i] = value.charCodeAt(i) & 0xff;
        return out;
      }
      case "list":
        return Array.isArray(value)
          ? value.map((v) => bytesIn(v, requiredElementType(type)))
          : value;
      case "record":
      case "value": {
        if (typeof value !== "object") return value;
        const entries = Object.entries(value as Record<string, unknown>);
        const fields = type.fields;
        if (fields)
          return Object.fromEntries(
            entries.map(([k, v]) => {
              const field = propertyAt(fields, k);
              return [k, field ? bytesIn(v, field) : v];
            }),
          );
        return type.of
          ? Object.fromEntries(entries.map(([k, v]) => [k, bytesIn(v, requiredElementType(type))]))
          : value;
      }
      default:
        return value;
    }
  }

  // ── Encoding ───────────────────────────────────────────────────────────

  function encode(result: unknown, type: WrenType): LocalValue {
    if (type.type === "void" || result == null) return null;
    switch (localSlot(type)) {
      case "scalar":
        return result as LocalValue;
      case "bytes":
        throw new Error("wren bindings: a VM-thread member cannot answer bytes yet.");
      case "value": {
        const text = JSON.stringify(result);
        // Its next use arrives as this text: parse it into this object.
        if (!wires.has(text)) {
          wires.set(text, result);
          if (wires.size > WIRE_CACHE) {
            const first = wires.keys().next();
            if (!first.done) wires.delete(first.value);
          }
        }
        return text;
      }
      case "handle": {
        const instance = result as object;
        let id = ids.get(instance);
        if (id === undefined) {
          id = ++nextId;
          ids.set(instance, id);
          objects.set(id, { instance, refs: 0 });
        }
        const entry = objects.get(id);
        if (!entry) throw new TypeError("Missing interned Wren object");
        entry.refs++;
        return id;
      }
      case "json":
        return JSON.stringify(result);
    }
  }

  // ── Tables ─────────────────────────────────────────────────────────────

  function bindValueOrService(b: ServiceBinding): void {
    const d = b.desc;
    if (d.kind === "class") {
      const made = (b.impl as { constructors?: Record<string, Member["run"] | undefined> })
        .constructors;
      for (const [name, entry] of Object.entries(d.constructors)) {
        const host = ctorList(entry).find((x) => x.where === "host");
        const fn = made?.[name] as ((a: Record<string, unknown>, c: Caller) => unknown) | undefined;
        if (!host || !fn) continue;
        add(`${d.wire}.${name}`, {
          self: "none",
          params: ordered(host.params),
          returns: { type: "handle", cls: d },
          run: (_s, a) => fn(a, NO_CALLER),
        });
      }
      return;
    }
    const impl = b.impl as Record<string, unknown> & {
      statics?: Record<string, (a: Record<string, unknown>, c: Caller) => unknown>;
      staticProps?: Record<string, () => unknown>;
      constructors?: Record<string, (a: Record<string, unknown>, c: Caller) => unknown>;
      methods?: Record<string, (a: Record<string, unknown>, c: Caller) => unknown>;
      props?: Record<string, (self: unknown) => unknown>;
    };
    const statics = d.kind === "service" ? d.methods : d.statics;
    const group = (d.kind === "service" ? impl : (impl.statics ?? {})) as Record<
      string,
      ((a: Record<string, unknown>, c: Caller) => unknown) | undefined
    >;
    for (const [name, m] of Object.entries(statics)) {
      const fn = group[name];
      if (!fn || m.where !== "host") continue;
      add(`${d.wire}.${name}`, {
        self: "none",
        params: ordered(m.params),
        returns: m.returns,
        run: (_s, a) => fn(a, NO_CALLER),
      });
    }
    if (d.kind === "service") return;
    const selfType: WrenType = { type: "value", cls: d, fields: d.allFields };
    for (const [name, entry] of Object.entries(d.constructors)) {
      const fn = impl.constructors?.[name];
      for (const c of ctorList(entry)) {
        if (!fn || c.where !== "host") continue;
        add(`${d.wire}.${name}`, {
          self: "none",
          params: ordered(c.params),
          returns: selfType,
          run: (_s, a) => fn(a, NO_CALLER),
        });
      }
    }
    for (const [name, m] of Object.entries(d.methods)) {
      const fn = impl.methods?.[name];
      if (!fn || m.where !== "host") continue;
      add(`${d.wire}.${name}`, {
        self: "value",
        params: ordered(m.params),
        returns: m.returns,
        run: (self, a) => fn({ ...a, self }, NO_CALLER),
      });
    }
    for (const [name, p] of Object.entries(d.staticProps)) {
      const fn = impl.staticProps?.[name];
      if (!fn || p.where !== "host") continue;
      add(`${d.wire}.${name}`, { self: "none", params: [], returns: p.type, run: () => fn() });
    }
    for (const [name, p] of Object.entries(d.props)) {
      const fn = impl.props?.[name];
      if (!fn || p.where !== "host") continue;
      add(`${d.wire}.${name}`, {
        self: "value",
        params: [],
        returns: p.type,
        run: (self) => fn(self),
      });
    }
  }

  /** A VM-thread class's instance members, run on the object its id names. */
  function bindClass(c: ClassDesc): void {
    const erased = (self: unknown) => self as Erased;
    const accessor = (self: unknown, name: string) => {
      const props = erased(self).props;
      if (!props) throw new TypeError(`Wren object is missing properties for ${name}`);
      const value = props[name];
      if (!value) throw new TypeError(`Wren object is missing property ${name}`);
      return value;
    };
    for (const [name, p] of Object.entries(c.props)) {
      if (p.where !== "host") continue;
      add(`${c.wire}.${name}`, {
        self: "handle",
        params: [],
        returns: p.type,
        run: (self) => accessor(self, name).get(),
      });
      if (!p.readOnly)
        add(`${c.wire}.${name}=`, {
          self: "handle",
          params: [["value", p.type]],
          returns: { type: "void" },
          run: (self, a) => {
            const slot = accessor(self, name);
            if (!slot.set) throw new TypeError(`Wren property ${name} has no setter`);
            return slot.set(a["value"]);
          },
        });
    }
    for (const [name, m] of Object.entries(c.methods)) {
      if (m.where !== "host") continue;
      add(`${c.wire}.${name}`, {
        self: "handle",
        params: ordered(m.params),
        returns: m.returns,
        run: (self, a) => {
          const methods = erased(self).methods;
          if (!methods) throw new TypeError(`Wren object has no methods for ${name}`);
          const method = methods[name];
          if (!method) throw new TypeError(`Wren object has no method ${name}`);
          return method.call(methods, a, NO_CALLER);
        },
      });
    }
  }

  const seenClasses = new Set<ClassDesc>();
  const bindAll = (list: readonly ServiceBinding[]) => {
    for (const b of list) {
      if (b.desc.kind === "class" && !seenClasses.has(b.desc)) {
        seenClasses.add(b.desc);
        bindClass(b.desc);
      }
      bindValueOrService(b);
    }
  };
  bindAll(services);

  return {
    add: bindAll,
    call(args) {
      const wire = args[0];
      const member = typeof wire === "string" ? members.get(wire) : undefined;
      if (!member)
        throw new Error(`wren bindings: nothing in this thread answers ${String(wire)}.`);
      let at = 1;
      const self =
        member.self === "none"
          ? null
          : member.self === "value"
            ? fields(String(args[at++]))
            : object(args[at++], String(wire));
      const a: Record<string, unknown> = {};
      for (const [name, type] of member.params) a[name] = decode(args[at++], type, String(wire));
      return encode(member.run(self, a), member.returns);
    },
    binary(wire) {
      const cached = binarySlots.get(wire);
      if (cached !== undefined) return cached;
      const member = members.get(wire);
      // Not bound yet (its module still to load): ask again next time.
      if (!member) return null;
      let slots: number[] | null = null;
      const lead = member.self === "none" ? 1 : 2;
      member.params.forEach(([, type], i) => {
        if (localSlot(type) === "bytes") (slots ??= []).push(lead + i);
      });
      binarySlots.set(wire, slots);
      return slots;
    },
    release(id) {
      const entry = objects.get(id);
      if (!entry || --entry.refs > 0) return;
      objects.delete(id);
      ids.delete(entry.instance);
    },
  };
}
