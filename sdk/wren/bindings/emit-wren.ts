import { defined } from "../invariants.ts";
// Descriptor → Wren source. The output is compiled into the VM's bootstrap as
// library code (createVM's stdlib/`library` slot), so its frames are labelled
// `stdlib` and never blamed on a user line. Every host member calls the
// generic `Host.callJSON(name, arg)` / `Host.callBin` bridge; dispatch.ts
// answers on the host side from the same descriptor.
//
// Conventions the emitter guarantees (and the round trip holds it to):
//   - one member per source line, with a `// Class.member` comment above it,
//     so Help's and Scribe's source parsers read generated code like
//     hand-written code;
//   - arguments are checked in Wren with the stdlib's `Ensure`, so a bad
//     argument aborts with the stdlib's usual message ("Expected 'String'
//     argument for 'path'") before anything reaches the host; a setter's
//     message names its prop;
//   - trailing optional params become shorter arity overloads that delegate
//     to the full one with nulls (Wren dispatches on name + arity only); a
//     constructor cannot delegate, so each of its arities declares the
//     missing params as local vars instead;
//   - the wire arg is a Map keyed by param name (`{"path": path}`); an
//     instance member adds `"self": id_`, a setter sends `"value"`;
//   - a member with a `t.bytes` param or return rides `Host.callBin`: the
//     JSON header, a newline, then the raw bytes. Top-level string-list
//     params use the WLS1 binary envelope, assembled by RawHost_ in C.
//
// VM members (a `wren` body) and fragments (a descriptor's `wren` members,
// emitted verbatim) may rely on this storage: a class instance's `_id` (set
// by the generated `construct new_(id)`), a value's Map (`toMap_`; a
// constructor or subclass sets it with `setMap_(m)`). Bodies are statements:
// a getter or a method that answers something says `return`.
//
// `localStorage["yore.wren.bindingsDebug"]="1"` dumps the generated source
// with line numbers (see `debugDump`).
//
// Pure: string in, string out.

import {
  ctorList,
  type AnyDesc,
  type ClassDesc,
  type ConstDesc,
  type CtorDesc,
  type MethodDesc,
  type PropDesc,
  type ServiceDesc,
  type ValueDesc,
} from "./define.ts";
import {
  requiredTypeClass,
  requiredElementType,
  localSlot,
  wrenClassName,
  type Params,
  type WrenType,
} from "./types.ts";
import { FLUSH, POST_ARGS } from "../host-source.ts";
import { WATCHDOG_MESSAGE } from "../debug-protocol.ts";

/** The host method a parked call is waited on again through
 *  (`Callbacks_.resume_`, dispatch.ts). */
export const RESUME = "__wren.resume";

/** The one-way post the block runner makes as a block starts (its id) and
 *  ends (minus its id): the host answers the block's own host calls as the
 *  caller that handed the block over (dispatch.ts). */
export const BLOCK = "__wren.block";
/** A block failed inside its reporting fiber. */
export const FAILED = "__wren.failed";
/** An interpret finished: any early-answer ticket it never resumed is dead. */
export const ENDED = "__wren.ended";
/** A key sample's immediate answer, or the boundary where its block waited. */
export const ANSWER = "__wren.answer";
/** A fired block that did not run (released before its turn, or ended by
 *  the watchdog): an awaited run waiting on it fails (EventDesc.awaited). */
export const DROPPED = "__wren.dropped";
/** Adopt a synchronous callback on a live host object's owner. */
export const OWN = "__wren.own";
/** Release a synchronous callback from Wren as soon as its wiring goes away. */
export const RELEASE = "__wren.release";

/** Most params a `t.fn` block may declare (the block runner's arity arms). */
export const MAX_FN_PARAMS = 8;

/** The binding runtime every generated class relies on: one proxy per handle
 *  id (so `a == b` holds across calls) and the blocks the host may call back.
 *  Compiled once per bootstrap, before any generated class. */
/**
 * The binding runtime. `classModules` (class name → module path) lets a
 * handle or value of a class whose module the program never imported still
 * arrive as itself: the first one loads its module (a Wrench form's
 * `listBox1`, a `Widget` a member returns that is really a `Toolbar`).
 */
export function bindingRuntimeSource(classModules: Readonly<Record<string, string>> = {}): string {
  const paths = [...new Set(Object.values(classModules))].sort();
  const byModule = paths.map(
    (path) =>
      `    ${JSON.stringify(path)}: ${JSON.stringify(
        Object.keys(classModules)
          .filter((c) => classModules[c] === path)
          .sort(),
      )},`,
  );
  // An import is a statement of its own, not an if's body: each sits in a block.
  const loads = paths.map(
    (path) =>
      `    if (path == ${JSON.stringify(path)}) {\n      import ${JSON.stringify(path)}\n    }`,
  );
  const arms = Array.from({ length: MAX_FN_PARAMS + 1 }, (_, n) => {
    const args = Array.from({ length: n }, (_, i) => `a[${String(i)}]`).join(", ");
    return `    if (fn.arity == ${String(n)}) return fn.call(${args})`;
  });
  return `
// Binding runtime (generated by sdk/wren/bindings/emit-wren.ts). Every
// generated value class descends from json-parser.wren's Value_.
class Refs_ {
  // Every bound class by name, so a class in one module can name one in
  // another without importing it into the caller's scope.
  static register(name, make) {
    if (__makers == null) __makers = {}
    __makers[name] = make
  }
  static registerClass(name, cls) {
    if (__classes == null) __classes = {}
    __classes[name] = cls
  }
  static cls(name) {
    var cls = __classes == null ? null : __classes[name]
    if (cls == null && ClassModules_.load_(name)) cls = __classes[name]
    if (cls == null) Fiber.abort("No binding class %(name).")
    return cls
  }
  // An object the VM made itself, under the id the host knows it by.
  static add(id, obj) {
    if (__live == null) __live = {}
    __live[id] = obj
    return obj
  }
  static get(ref) {
    if (ref == null) return null
    if (__live == null) __live = {}
    var id = ref["__ref"][1]
    var have = __live[id]
    if (have != null) return have
    var cls = ref["__ref"][0]
    var make = __makers == null ? null : __makers[cls]
    if (make == null && ClassModules_.load_(cls)) make = __makers[cls]
    if (make == null) Fiber.abort("No binding class %(cls).")
    have = make.call(id)
    __live[id] = have
    return have
  }
  // A value that may be a handle's ref (a oneOf).
  static maybe(v) { v is Map && v.containsKey("__ref") ? get(v) : v }
  static ref(obj) { obj == null ? null : {"__ref": [obj.type.name, obj.id_]} }
  static value(name, m) {
    if (m == null) return null
    var token = m.containsKey("__answer") ? m["__answer"] : null
    var v = cls(name).fromMap_(m)
    if (token != null) Answers_.took_(token)
    return v
  }
  // A value a VM-thread member answered, as its encoded fields (parsed only
  // if a field is read).
  static valueWire(name, w) { w == null ? null : cls(name).fromWire_(w) }
  // An object a VM-thread member made, by its id there: a fresh proxy
  // whose collection releases it (LocalRef_).
  static local(name, id) { id == null ? null : cls(name).local_(id) }
  static list(l, fn) { l == null ? null : l.map(fn).toList }
  static map(m, fn) {
    if (!(m is Map)) return m
    var out = {}
    for (k in m.keys) out[k] = m[k] == null ? null : fn.call(m[k])
    return out
  }
  // Bytes inside a value or a block's args cross as text, one character per
  // byte: back to a String of those bytes, and out again.
  static bytes(s) {
    if (!(s is String)) return s
    var out = []
    for (c in s.codePoints) out.add(String.fromByte(c))
    return out.join()
  }
  static byteText(b) {
    if (!(b is String)) return b
    var out = []
    for (c in b.bytes) out.add(String.fromCodePoint(c))
    return out.join()
  }
  // A Map literal with some fields converted (a record's handles, values).
  // A Map a value class's record twin describes: only the record's keys,
  // and every required one.
  static admitsRecord_(value, keys, required) {
    if (!(value is Map)) return false
    for (key in value.keys) if (!keys.contains(key)) return false
    for (key in required) if (!value.containsKey(key)) return false
    return true
  }
  static record(m, fns) {
    // A generated value standing for the record: its fields, as they cross.
    if (m is Value_) return m.toMap_
    if (!(m is Map)) return m
    var out = {}
    for (k in m.keys) out[k] = fns.containsKey(k) && m[k] != null ? fns[k].call(m[k]) : m[k]
    return out
  }
}
// The module each generated class is in, loaded on its class's first use.
class ClassModules_ {
  static load_(name) {
    if (__of == null) {
      __of = {}
      var byModule = {
${byModule.join("\n")}
      }
      for (path in byModule.keys) for (c in byModule[path]) __of[c] = path
    }
    var path = __of[name]
    if (path == null) return false
${loads.join("\n")}
    return true
  }
}
class Answers_ {
  static took_(token) {
    if (__taken == null) __taken = []
    __taken.add(token)
  }
  static take_() {
    var tokens = __taken
    __taken = null
    return tokens
  }
  static report_(token, verb) {
    if (token != null) Host.post("${ANSWER}", JSON_.stringify([verb, token]))
    return true
  }
  static enter_(tokens) {
    if (tokens != null) Host.post("${ANSWER}", JSON_.stringify(["enter", tokens]))
  }
  static leave_(tokens) {
    if (tokens != null) Host.post("${ANSWER}", JSON_.stringify(["leave", tokens]))
  }
}
class Callbacks_ {
  static next_() {
    if (__fns == null) {
      __fns = {}
      __decode = {}
      __next = 0
    }
    __next = __next + 1
    return __next
  }
  static add(fn, decode) {
    var id = next_()
    __fns[id] = fn
    __decode[id] = decode
    return id
  }
  // Registration waits for validation/adoption. A flush's earlier posts
  // (including the owner's construction) are applied before this call.
  // The wrapper keeps only its id: release drops the user closure itself.
  static own_(owner, fn) {
    if (!(fn is Fn)) Fiber.abort("Expected a callback function.")
    var ownerId = owner.id_
    var id = next_()
    Host.callJSON("${OWN}", {"id": id, "owner": ownerId})
    __fns[id] = fn
    var invoke = Fn.new {|args|
      var live = __fns[id]
      if (live == null) return null
      return run_(live, args)
    }
    tagContext_(invoke, id)
    return [id, invoke]
  }
  static releaseOwned_(owned) {
    release(owned[0])
    Host.postJSON("${RELEASE}", owned[0])
  }
  static release(id) {
    if (__fns == null) return
    __fns.remove(id)
    __decode.remove(id)
  }
  // A host call the host answered early because blocks came due while it
  // waited (a slider moved while dialog.result() was pending): run them,
  // then wait on the same call again. Anything else is the call's answer.
  static resume_(r) {
    while (r is Map && r.containsKey("__wren_resume")) {
      for (run in r["run"]) early_(run[0], run[1], run[2])
      r = Host.parse(Host.call("${RESUME}", JSON_.stringify(r["__wren_resume"])))
    }
    return r
  }
  foreign static tagContext_(fn, id)
  foreign static reportErrors_(fiber)
  static fireQueue_(ticket, id, json, run) {
    return runBlock_(id, json, false, ticket, run)
  }
  static early_(id, json, run) {
    return runBlock_(id, json, true, -1, run)
  }
  // A block runs between two posts that tell the host it is running, so
  // its host calls are its own caller's (the form that handed it over). Its
  // error is reported without ending the code that fired it. Decode before
  // the boundary: a decode error means the binding itself is broken. Every
  // post names \`run\`, the token the host gave this fire, so each run
  // settles with its own result however a block's runs interleave.
  static runBlock_(id, json, early, ticket, run) {
    var fn = __fns == null ? null : __fns[id]
    if (fn == null) {
      Host.post("${DROPPED}", "%(run)")
      return
    }
    var a = Host.parse(json)
    if (__decode[id] != null) a = __decode[id].call(a)
    var ts = Answers_.take_()
    Host.post("${BLOCK}", "[%(id),%(run)]")
    Answers_.enter_(ts)
    var invoke = Fn.new { run_(fn, a) }
    tagContext_(invoke, id)
    var f = Fiber.new(invoke)
    reportErrors_(f)
    var r = f.try()
    Answers_.leave_(ts)
    // End must still stop the whole interpret, including a waiting handler.
    if (f.error == ${wrenString(WATCHDOG_MESSAGE)}) {
      Host.post("${DROPPED}", "%(run)")
      Fiber.abort(f.error)
    }
    if (f.error == null) {
      Host.post("${BLOCK}", "[%(-id),%(run)]")
    } else {
      Host.post("${FAILED}", JSON_.stringify([id, early, ticket, run]))
    }
    return r
  }
  static run_(fn, a) {
${arms.join("\n")}
  }
}
`;
}

// ── Expressions ──────────────────────────────────────────────────────────

/** The Wren expression for the class a value of this type is an instance
 *  of: a core class by name, a bound class through the registry (it may
 *  live in another module). */
function classExpr(type: WrenType): string | null {
  if (type.type === "handle" || type.type === "value")
    return `Refs_.cls(${wrenString(requiredTypeClass(type).name)})`;
  return wrenClassName(type);
}

/** Does a value of this type need converting between Wren and the wire? */
function coded(type: WrenType): boolean {
  if (type.type === "handle" || type.type === "value" || type.type === "fn") return true;
  // Nested bytes cross as text (a whole bytes param or return never reaches here).
  if (type.type === "bytes") return true;
  if (type.type === "list") return coded(requiredElementType(type));
  if (type.type === "oneOf") return (type.anyOf ?? []).some(coded);
  if (type.type === "record")
    return Object.values(type.fields ?? {}).some(coded) || (!!type.of && coded(type.of));
  return false;
}

/** Wren value → wire value. `expr` must be a plain variable (it may repeat). */
function encode(expr: string, type: WrenType): string {
  switch (type.type) {
    case "handle":
      return `Refs_.ref(${expr})`;
    case "bytes":
      return `Refs_.byteText(${expr})`;
    case "value":
      // A value crosses as it is: JSON_ writes its cached wire text, so one
      // read from the host (Color.window) is never parsed to be written
      // again. A Map literal may stand for a value (an item of a scene's
      // list), and crosses as it is too.
      return expr;
    case "fn":
      return `(${expr} == null ? null : Callbacks_.add(${expr}, ${fnDecoder(type.params ?? {})}))`;
    case "list":
      return coded(requiredElementType(type))
        ? `Refs_.list(${expr}) {|e| ${encode("e", requiredElementType(type))} }`
        : expr;
    case "record": {
      // A Map of values (by any key): each entry converted.
      if (type.of && coded(type.of)) return `Refs_.map(${expr}) {|e| ${encode("e", type.of)} }`;
      // A Map literal whose fields hold handles or values (a dialog's body
      // widget): each such field converted, the rest as they are.
      const conv = Object.entries(type.fields ?? {})
        .filter(([, f]) => coded(f))
        .map(([k, f]) => `${wrenString(k)}: Fn.new {|e| ${encode("e", f)} }`);
      return conv.length ? `Refs_.record(${expr}, {${conv.join(", ")}})` : expr;
    }
    case "oneOf": {
      // The coded alternatives by their Wren class, the rest as they are.
      let out = expr;
      for (const alt of [...(type.anyOf ?? [])].reverse())
        if (coded(alt))
          out = `(${expr} is ${String(classExpr(alt))} ? ${encode(expr, alt)} : ${out})`;
      return out;
    }
    default:
      return expr;
  }
}

/** Wire value → Wren value. `expr` may be any expression (used once). */
function decode(expr: string, type: WrenType): string {
  switch (type.type) {
    case "handle":
      return `Refs_.get(${expr})`;
    case "bytes":
      return `Refs_.bytes(${expr})`;
    case "value":
      return `Refs_.value(${wrenString(requiredTypeClass(type).name)}, ${expr})`;
    case "list":
      return coded(requiredElementType(type))
        ? `Refs_.list(${expr}) {|e| ${decode("e", requiredElementType(type))} }`
        : expr;
    case "record": {
      if (type.of && coded(type.of)) return `Refs_.map(${expr}) {|e| ${decode("e", type.of)} }`;
      const conv = Object.entries(type.fields ?? {})
        .filter(([, f]) => coded(f))
        .map(([k, f]) => `${wrenString(k)}: Fn.new {|e| ${decode("e", f)} }`);
      return conv.length ? `Refs_.record(${expr}, {${conv.join(", ")}})` : expr;
    }
    case "oneOf":
      return (type.anyOf ?? []).some((a) => a.type === "handle") ? `Refs_.maybe(${expr})` : expr;
    default:
      return expr;
  }
}

/** The Fn that turns a fired callback's positional wire args into Wren
 *  values, or `null` when none needs converting. */
function fnDecoder(params: Params): string {
  const types = Object.values(params);
  if (!types.some(coded)) return "null";
  const items = types.map((ty, i) => decode(`a[${String(i)}]`, ty));
  return `Fn.new {|a| [${items.join(", ")}] }`;
}

/** A Wren list literal of strings. */
function wrenList(items: readonly string[]): string {
  return `[${items.map(wrenString).join(", ")}]`;
}

export function wrenString(text: string): string {
  return JSON.stringify(text).replace(/%/g, "\\%");
}

/** A constant's value as a Wren literal. */
function literal(value: ConstDesc["value"]): string {
  if (value === null) return "null";
  if (typeof value === "string") return wrenString(value);
  return String(value);
}

/** `Ensure` statements for one parameter (none for `any` and `text`).
 *  `label` is the name the message gives (a setter's prop). */
function checks(name: string, type: WrenType, label = name): string[] {
  const q = wrenString(label);
  const plain = ((): string[] => {
    switch (type.type) {
      case "string":
      case "path":
      case "bytes":
        return [`Ensure.string(${name}, ${q})`];
      case "int":
        return [`Ensure.int(${name}, ${q})`];
      case "num":
        return [`Ensure.num(${name}, ${q})`];
      case "bool":
        return [`Ensure.bool(${name}, ${q})`];
      case "list":
        return [`Ensure.list(${name}, ${q})`];
      case "record":
        return [`Ensure.map(${name}, ${q})`];
      case "handle":
      case "value":
        return [`Ensure.type(${name}, ${String(classExpr(type))}, ${q})`];
      case "enum": {
        const options = type.options ?? [];
        const list = `[${options.map(wrenString).join(", ")}]`;
        const said = options.map((o) => `'${o}'`).join(", ");
        return [
          `Ensure.string(${name}, ${q})`,
          `if (!${list}.contains(${name})) Ensure.argumentError(${wrenString(`Expected one of ${said} for '${label}'`)})`,
        ];
      }
      case "fn": {
        const max = Object.keys(type.params ?? {}).length;
        return [
          `if (!(${name} is Fn) || ${name}.arity > ${String(max)}) Ensure.argumentError(${wrenString(`Expected 'Fn' with at most ${String(max)} parameters argument for '${label}'`)})`,
        ];
      }
      case "oneOf": {
        const classes = (type.anyOf ?? []).map(classExpr);
        const test = classes.map((c) => `(${name} is ${String(c)})`).join(" || ");
        const said = (type.anyOf ?? []).map((a) => `'${String(wrenClassName(a))}'`).join(" or ");
        return [
          `if (!(${test})) Ensure.argumentError(${wrenString(`Expected ${said} argument for '${label}'`)})`,
        ];
      }
      default:
        return [];
    }
  })();
  if (!type.optional || plain.length === 0) return plain;
  if (plain.length === 1) return [`if (${name} != null) ${defined(plain[0], "single check")}`];
  return [`if (${name} != null) {`, ...plain.map((s) => `  ${s}`), `}`];
}

/** Wren source lines without their common indentation (a template literal's). */
export function dedent(text: string): string[] {
  const lines = text.replace(/^\n+|\s+$/g, "").split("\n");
  const indents = lines.filter((l) => l.trim()).map((l) => /^ */.exec(l)?.[0].length ?? 0);
  const cut = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => l.slice(cut));
}

// ── Members ──────────────────────────────────────────────────────────────

interface Call {
  /** Host method name. */
  readonly wire: string;
  /** Wire-map entries before the params (`"self": id_`). */
  readonly lead: readonly string[];
  readonly params: Params;
  readonly returns: WrenType;
  /** Answered in the VM's own thread (`@wren-thread vm`): `lead` is then
   *  the receiver's positional slot (`id_`, `wire_`), not a map entry. */
  readonly local?: boolean;
  /** A one-way post (a setter, a `@wren-nowait` member): `Host.postJSON`,
   *  no reply, the fiber never parks. Bytes still ride the waited call. */
  readonly nowait?: boolean;
}

// ── VM-thread members (`@wren-thread vm`) ────────────────────────────────
//
// `LocalHost_.local(wire, receiver?, a, b, …)` is a synchronous foreign
// call answered in the VM's own thread (wren_host.c's fn_local; local.ts
// answers it). Each argument crosses as one typed slot: numbers, strings,
// bools and null as themselves, a value as its cached encoded fields
// (`wire_`), a VM-thread object as its id, anything else as JSON text.
// local.ts decodes by the same types, so both sides agree by construction.

/** The most arguments `LocalHost_.local` takes (Wren's 16, less the wire). */
export const MAX_LOCAL_ARGS = 15;

function localArg(name: string, type: WrenType): string {
  switch (localSlot(type)) {
    case "scalar":
    case "bytes":
      return name;
    case "value":
      return `(${name} == null ? null : ${name}.wire_)`;
    case "handle":
      return `(${name} == null ? null : ${name}.id_)`;
    case "json": {
      // A union's values and numbers are already JSON text (a value's
      // cached wire, a number's own spelling): only the rest is encoded.
      if (type.type !== "oneOf") return `JSON_.stringify(${encode(name, type)})`;
      let out = `JSON_.stringify(${encode(name, type)})`;
      for (const alt of [...(type.anyOf ?? [])].reverse()) {
        if (alt.type === "value")
          out = `(${name} is ${String(classExpr(alt))} ? ${name}.wire_ : ${out})`;
        else if (alt.type === "num" || alt.type === "int" || alt.type === "bool")
          out = `(${name} is ${String(wrenClassName(alt))} ? ${name}.toString : ${out})`;
      }
      return type.optional ? `(${name} == null ? null : ${out})` : out;
    }
  }
}

function localResult(expr: string, type: WrenType): string {
  switch (type.type) {
    case "void":
      return expr;
    case "value":
      return `Refs_.valueWire(${wrenString(requiredTypeClass(type).name)}, ${expr})`;
    case "handle":
      return `Refs_.local(${wrenString(requiredTypeClass(type).name)}, ${expr})`;
    default:
      return localSlot(type) === "scalar" ? expr : decode(`Host.parse(${expr})`, type);
  }
}

function localCall(wire: string, lead: readonly string[], params: Params): string {
  const args = [
    wrenString(wire),
    ...lead,
    ...Object.entries(params).map(([n, t]) => localArg(n, t)),
  ];
  if (args.length - 1 > MAX_LOCAL_ARGS)
    throw new Error(
      `${wire}: a VM-thread member takes at most ${String(MAX_LOCAL_ARGS)} arguments.`,
    );
  return `LocalHost_.local(${args.join(", ")})`;
}

// ── Positional posts ─────────────────────────────────────────────────────
//
// A one-way post's arguments cross as typed slots of the synchronous local
// foreign (`LocalHost_.local(POST_ARGS, wire, receiver?, a, b, …)`), not as a
// JSON map: numbers, strings, bools and null as themselves, a handle as its
// id, a value as its cached wire text, anything else as JSON text. Building
// the map and stringifying it in Wren allocated a String per piece, and in a
// large program each one cost a share of a collection over the whole heap
// (docs/superpowers/plans/2026-11-04-wren-wire-without-json.md).
// dispatch.ts's `fromSlot` decodes by the same `localSlot` table.

/** The most params a positional post takes: Wren's 16 slots, less the
 *  marker, the wire, the receiver and the frames wren_host.c appends. */
export const MAX_POST_PARAMS = 12;

/** A positional post's receiver slot, from the map entry the JSON wire
 *  would have carried, or undefined when it has no slot form. */
function leadSlots(lead: readonly string[]): string[] | undefined {
  if (lead.length === 0) return [];
  if (lead.length !== 1) return undefined;
  if (lead[0] === `"self": id_`) return ["id_"];
  // A value's fields: the text it keeps (a value read from the host is
  // that text already), as JSON_ would have written it.
  if (lead[0] === `"self": toMap_`) return ["wire_"];
  return undefined;
}

function postSlot(name: string, type: WrenType): string {
  // A block crosses as its Callbacks_ id, a number.
  if (type.type === "fn") return encode(name, type);
  switch (localSlot(type)) {
    case "scalar":
      return name;
    case "handle":
      return `(${name} == null ? null : ${name}.id_)`;
    case "value":
      // A Map literal may stand for a value: it crosses as its JSON.
      return `(${name} == null ? null : (${name} is Value_ ? ${name}.wire_ : Host.stringify(${name})))`;
    default:
      return `Host.stringify(${encode(name, type)})`;
  }
}

/** The positional post for a one-way member, or undefined when one of its
 *  params cannot cross as a slot (bytes ride the waited binary call). */
function postArgs(wire: string, lead: readonly string[], params: Params): string | undefined {
  const receiver = leadSlots(lead);
  const names = Object.keys(params);
  if (!receiver || names.length > MAX_POST_PARAMS) return undefined;
  if (names.some((n) => localSlot(defined(params[n], "post parameter")) === "bytes"))
    return undefined;
  const slots = [
    wrenString(POST_ARGS),
    wrenString(wire),
    ...receiver,
    ...names.map((n) => postSlot(n, defined(params[n], "post parameter"))),
  ];
  return `LocalHost_.local(${slots.join(", ")})`;
}

/** The body of one full-arity host member: checks, then the host call. */
function callBody(call: Call): string[] {
  if (call.local) {
    const lines = Object.keys(call.params).flatMap((n) =>
      checks(n, defined(call.params[n], "required call.params[n]")),
    );
    const invoke = localCall(call.wire, call.lead, call.params);
    lines.push(
      call.returns.type === "void" ? invoke : `return ${localResult(invoke, call.returns)}`,
    );
    return lines;
  }
  const names = Object.keys(call.params);
  const bytesParam = names.find(
    (n) => defined(call.params[n], "required call.params[n]").type === "bytes",
  );
  const stringLists = names.filter((n) => {
    const type = defined(call.params[n], "required call.params[n]");
    return type.type === "list" && type.of?.type === "string";
  });
  const entries = [
    ...call.lead,
    ...names
      .filter((n) => n !== bytesParam && (call.nowait || !stringLists.includes(n)))
      .map(
        (n) => `${wrenString(n)}: ${encode(n, defined(call.params[n], "required call.params[n]"))}`,
      ),
  ];
  const map = `{${entries.join(", ")}}`;
  const lines = names.flatMap((n) => checks(n, defined(call.params[n], "required call.params[n]")));
  const ret = call.returns;
  if (stringLists.length && !call.nowait) {
    const payload = `Host.encodeLists(${wrenString(call.wire)}, JSON_.stringify(${map}), [${stringLists.join(", ")}], [${stringLists.map(wrenString).join(", ")}], ${bytesParam ?? '""'})`;
    const raw = `Host.callBin(${wrenString(call.wire)}, ${payload})`;
    lines.push(
      `return ${ret.type === "bytes" ? raw : decode(`Callbacks_.resume_(Host.parse(${raw}))`, ret)}`,
    );
  } else if (bytesParam !== undefined || ret.type === "bytes") {
    const bytesType = bytesParam ? defined(call.params[bytesParam], "required bytesParam") : null;
    const bytesSuffix =
      bytesParam === undefined
        ? ""
        : bytesType?.optional
          ? ` + (${bytesParam} != null ? "\\n" + ${bytesParam} : "")`
          : ` + "\\n" + ${bytesParam}`;
    const payload =
      bytesParam === undefined
        ? `JSON_.stringify(${map}) + "\\n"`
        : `JSON_.stringify(${map})${bytesSuffix}`;
    const raw = `Host.callBin(${wrenString(call.wire)}, ${payload})`;
    lines.push(
      `return ${ret.type === "bytes" ? raw : decode(`Callbacks_.resume_(Host.parse(${raw}))`, ret)}`,
    );
  } else if (call.nowait) {
    lines.push(
      postArgs(call.wire, call.lead, call.params) ??
        `Host.postJSON(${wrenString(call.wire)}, ${map})`,
    );
  } else {
    lines.push(`return ${decode(`Host.callJSON(${wrenString(call.wire)}, ${map})`, ret)}`);
  }
  return lines;
}

function block(head: string, body: readonly string[], indent: string): string[] {
  if (body.length === 1 && !defined(body[0], "required body[0]").includes("\n"))
    return [`${indent}${head} { ${defined(body[0], "required body[0]").replace(/^return /, "")} }`];
  return [`${indent}${head} {`, ...body.map((l) => `${indent}  ${l}`), `${indent}}`];
}

/** A VM member's body: the checks, then its statements. */
function vmBody(params: Params, wren: string): string[] {
  return [...Object.entries(params).flatMap(([n, ty]) => checks(n, ty)), ...dedent(wren)];
}

/** The number of required params (the trailing optionals are not). */
function requiredCount(params: Params): number {
  const names = Object.keys(params);
  let required = names.length;
  while (
    required > 0 &&
    defined(params[defined(names[required - 1], "parameter name")], "parameter").optional
  )
    required--;
  return required;
}

/** A method (host or VM) and its shorter arity overloads. */
function methodLines(
  owner: string,
  name: string,
  m: MethodDesc,
  wire: string,
  lead: readonly string[],
  isStatic: boolean,
  local = false,
): string[] {
  const names = Object.keys(m.params);
  const prefix = isStatic ? "static " : "";
  const out: string[] = [];
  for (let arity = requiredCount(m.params); arity <= names.length; arity++) {
    const ps = names.slice(0, arity);
    // The subscript (`@wren-operator []`, one required index) is spelled
    // `[index]`; it never has a shorter arity to forward.
    const head = name === "[]" ? `[${ps.join(", ")}]` : `${prefix}${name}(${ps.join(", ")})`;
    out.push(`  // ${owner}.${head.replace(/^static /, "")}`);
    if (arity < names.length) {
      // A host member sends null (the dispatcher applies a default); a VM
      // member gets its default here.
      const missing = (n: string) => {
        const d = defined(m.params[n], "required m.params[n]").default;
        return m.where === "vm" && d !== undefined ? literal(d as ConstDesc["value"]) : "null";
      };
      const full = names.map((n, i) => (i < arity ? n : missing(n))).join(", ");
      // Through the receiver: a bare call would resolve to a parameter
      // that shares the member's name (`color(color)`).
      const receiver = isStatic ? owner : "this";
      out.push(...block(head, [`return ${receiver}.${name}(${full})`], "  "));
    } else if (m.where === "vm") {
      const body = m.wren;
      if (body === undefined) throw new TypeError(`Missing Wren body for ${head}`);
      out.push(...block(head, vmBody(m.params, body), "  "));
    } else if (m.fluent) {
      // The host call answers nothing; the chain continues on this proxy.
      const nowait = m.nowait === true && !local;
      const body = callBody({
        wire,
        lead,
        params: m.params,
        returns: { type: "void" },
        local,
        nowait,
      });
      body[body.length - 1] = defined(
        body[body.length - 1],
        "required body[body.length - 1]",
      ).replace(/^return /, "");
      const after = m.after?.split("\n") ?? [];
      out.push(...block(head, [...body, ...after, "return this"], "  "));
    } else {
      const nowait = m.nowait === true && !local && m.returns.type === "void";
      out.push(
        ...block(
          head,
          callBody({ wire, lead, params: m.params, returns: m.returns, local, nowait }),
          "  ",
        ),
      );
    }
  }
  return out;
}

/** A prop's getter and (unless read-only) setter: host or VM. */
function propLines(
  owner: string,
  name: string,
  p: PropDesc,
  wire: string,
  lead: readonly string[],
  isStatic: boolean,
  local = false,
): string[] {
  if (p.where === "design") return [];
  const prefix = isStatic ? "static " : "";
  const out = [`  // ${owner}.${name}`];
  out.push(
    ...block(
      `${prefix}${name}`,
      p.where === "vm"
        ? dedent(vmProperty(p).get)
        : callBody({ wire, lead, params: {}, returns: p.type, local }),
      "  ",
    ),
  );
  if (p.readOnly) return out;
  out.push(`  // ${owner}.${name}=(value)`);
  const body = [
    // A bindable property given a Signal, Computed or Fn binds to it instead
    // (F16 § 2.1: `label.text = live { … }`), before the value checks.
    ...(p.bind
      ? [
          // wren-name-ok: std/signal's cells: the reactive core a binding reads (F16), not a tray kind
          "if (value is Signal || value is Computed || value is Fn) {",
          `  this.${p.bind}(value)`,
          "  return value",
          "}",
        ]
      : []),
    ...checks("value", p.type, name),
    ...(p.where === "vm"
      ? dedent(vmProperty(p).set ?? "")
      : local
        ? [localCall(`${wire}=`, lead, { value: p.type })]
        : [
            // A setter is a one-way post: the page is told, the fiber goes on.
            postArgs(`${wire}=`, lead, { value: p.type }) ??
              `Host.postJSON(${wrenString(`${wire}=`)}, {${[...lead, `"value": ${encode("value", p.type)}`].join(", ")}})`,
          ]),
    "return value",
  ];
  out.push(...block(`${prefix}${name}=(value)`, body, "  "));
  return out;
}

/** Each arity of each constructor. A missing trailing param is a local var
 *  holding its default (or null); `fallback` is the body of an entry that
 *  gives none.
 *
 *  `late`: each host constructor is also a LATE constructor,
 *  `late<Name>_(…)` with every parameter, which makes the host object for
 *  an object already allocated. Wren runs a superclass's constructor only
 *  through an explicit `super(…)`, so a subclass whose own constructor does
 *  not call it (`class Note is Window { construct new(path) { … } }`) can make
 *  its host object on first use with it instead. Each arity's constructor
 *  calls it, the defaults filled in. */
function ctorLines(
  owner: string,
  ctors: Readonly<Record<string, CtorDesc | readonly CtorDesc[]>>,
  fallback: (c: CtorDesc, name: string, given: readonly string[]) => string,
  late = false,
): string[] {
  const out: string[] = [];
  for (const [name, entry] of Object.entries(ctors)) {
    for (const c of ctorList(entry)) {
      const names = Object.keys(c.params);
      if (late && c.where === "host" && c.wren === undefined) {
        // The body under a name only this class has, so a constructor
        // reaches its own class's late constructor and never a subclass's
        // of the same arity; `late<Name>_` is the name callers use.
        const member = lateConstructorName(name, owner);
        const params = names.join(", ");
        out.push(
          `  // ${owner}.${name}(${params}) on an object already made`,
          ...block(
            `${member}(${params})`,
            [
              `if (hostMade_) Fiber.abort(${wrenString(`${owner} is made already: its constructor runs once.`)})`,
              ...vmBody(c.params, fallback(c, name, names)),
            ],
            "  ",
          ),
          `  ${lateConstructorName(name)}(${params}) { ${member}(${params}) }`,
        );
        for (let arity = requiredCount(c.params); arity <= names.length; arity++) {
          const args = names.map((n, i) => {
            if (i < arity) return n;
            const d = defined(c.params[n], "required c.params[n]").default;
            return d === undefined ? "null" : literal(d as ConstDesc["value"]);
          });
          out.push(
            `  // ${owner}.${name}(${names.slice(0, arity).join(", ")})`,
            `  construct ${name}(${names.slice(0, arity).join(", ")}) { ${member}(${args.join(", ")}) }`,
          );
        }
        continue;
      }
      for (let arity = requiredCount(c.params); arity <= names.length; arity++) {
        const ps = names.slice(0, arity);
        out.push(`  // ${owner}.${name}(${ps.join(", ")})`);
        const locals = names.slice(arity).map((n) => {
          const d = defined(c.params[n], "required c.params[n]").default;
          return `var ${n} = ${d === undefined ? "null" : literal(d as ConstDesc["value"])}`;
        });
        const given = Object.fromEntries(
          ps.map((n) => [n, defined(c.params[n], "required c.params[n]")]),
        );
        out.push(
          `  construct ${name}(${ps.join(", ")}) {`,
          ...[...locals, ...vmBody(given, c.wren ?? fallback(c, name, names))].map(
            (l) => `    ${l}`,
          ),
          "  }",
        );
      }
    }
  }
  return out;
}

/** A host constructor's late form (ctorLines): `new` is `lateNew_`; with
 *  its class, the body only that class has (`lateFormNew_`). */
export function lateConstructorName(ctor: string, owner = ""): string {
  return `late${owner}${defined(ctor[0], "required ctor[0]").toUpperCase()}${ctor.slice(1)}_`;
}

/** A fragment's members, indented into a class body. */
function fragment(wren: string): string[] {
  return wren.trim() ? dedent(wren).map((l) => (l ? `  ${l}` : l)) : [];
}

function serviceSource(s: ServiceDesc): string {
  const lines = [`// ${s.name}: ${s.description}`, `class ${s.name} {`];
  for (const [name, c] of Object.entries(s.constants))
    lines.push(`  // ${s.name}.${name}`, `  static ${name} { ${literal(c.value)} }`);
  const local = s.thread === "vm";
  for (const [name, p] of Object.entries(s.props))
    lines.push(...propLines(s.name, name, p, `${s.wire}.${name}`, [], true, local));
  for (const [name, m] of Object.entries(s.methods))
    lines.push(...methodLines(s.name, name, m, `${s.wire}.${name}`, [], true, local));
  lines.push(...fragment(s.wren), "}");
  return lines.join("\n");
}

/** The subscription method an event gets: `Click` → `onClick(fn)`. */
export function eventMethodName(event: string): string {
  return `on${event}`;
}

function classSource(c: ClassDesc): string {
  if (c.thread === "vm") return localClassSource(c);
  const head = c.extends ? `class ${c.name} is ${c.extends.name} {` : `class ${c.name} {`;
  const lines = [`// ${c.name}: ${c.description}`, head];
  if (c.construct) {
    if (c.extends) lines.push(`  construct new_(id) { super(id) }`);
    else lines.push(`  construct new_(id) { _id = id }`);
  }
  if (!c.extends && c.construct && c.idGetter) lines.push(`  id_ { _id }`);
  // A host constructor asks the host to make the object and adopts the id
  // it answers (a subclass cannot reach its root's `_id`: `init_` can).
  // Every root gets it: a subclass's host constructor calls it.
  if (!c.extends && c.construct && c.idGetter)
    lines.push(
      `  init_(ref) {`,
      // Bound once: a second binding would re-point the object and leak the
      // host object it had.
      `    if (_id != null) Fiber.abort(${wrenString(`${c.name} is made already: it is bound to its host object once.`)})`,
      `    _id = ref["__ref"][1]`,
      `    Refs_.add(_id, this)`,
      `  }`,
    );
  // Whether the object has its host object yet (a late constructor's guard).
  if (!c.extends && c.construct) lines.push(`  hostMade_ { _id != null }`);
  lines.push(
    ...ctorLines(
      c.name,
      c.constructors,
      (x, name) => {
        if (x.where !== "host") return 'Fiber.abort("no constructor body")';
        const map = Object.entries(x.params)
          .map(([n, ty]) => `${wrenString(n)}: ${encode(n, ty)}`)
          .join(", ");
        return `init_(Host.callJSON(${wrenString(`${c.wire}.${name}`)}, {${map}}))`;
      },
      true,
    ),
  );
  const self = [`"self": id_`];
  for (const [name, p] of Object.entries(c.props))
    lines.push(...propLines(c.name, name, p, `${c.wire}.${name}`, self, false));
  for (const [name, m] of Object.entries(c.methods))
    lines.push(...methodLines(c.name, name, m, `${c.wire}.${name}`, self, false));
  for (const [name, e] of Object.entries(c.events)) {
    if (!e.subscribable) continue;
    const method = eventMethodName(name);
    lines.push(`  // ${c.name}.${method}(fn)`);
    if (c.listeners === "vm") {
      lines.push(`  ${method}(fn) { on_(${wrenString(name)}, fn) }`);
      continue;
    }
    const fnType: WrenType = { type: "fn", params: e.args };
    // Subscribing returns the object, so a chain reads on (`b.onClick {…}`
    // inside `children([…])`), as the TypeScript hook returns `this`. It is
    // a one-way post, like a fluent setter: the page applies it in order
    // before anything the program does next, and a failure is a runtime
    // error at the line that subscribed while the program goes on.
    const body = callBody({
      wire: `${c.wire}.${method}`,
      lead: self,
      params: { fn: fnType },
      returns: { type: "void" },
      nowait: true,
    });
    body[body.length - 1] = defined(
      body[body.length - 1],
      "required body[body.length - 1]",
    ).replace(/^return /, "");
    lines.push(...block(`${method}(fn)`, [...body, "return this"], "  "));
  }
  lines.push(...fragment(c.wren), "}");
  if (c.construct)
    lines.push(`Refs_.register(${wrenString(c.name)}, Fn.new {|id| ${c.name}.new_(id) })`);
  lines.push(`Refs_.registerClass(${wrenString(c.name)}, ${c.name})`);
  return lines.join("\n");
}

/** A class whose objects live in the VM's own thread: a proxy holds the id
 *  and a LocalRef_, so collecting the proxy releases the object there. Such
 *  a class has no events (nothing in that thread can call the VM back). */
function localClassSource(c: ClassDesc): string {
  if (Object.keys(c.events).length)
    throw new Error(`${c.name}: a @wren-thread vm class cannot have events.`);
  const head = c.extends ? `class ${c.name} is ${c.extends.name} {` : `class ${c.name} {`;
  const lines = [`// ${c.name}: ${c.description}`, head];
  if (c.extends) lines.push(`  construct local_(id) { super(id) }`);
  else
    lines.push(
      `  construct local_(id) { init_(id) }`,
      `  init_(id) {`,
      `    _id = id`,
      `    _ref = LocalRef_.new(id)`,
      `  }`,
      `  id_ { _id }`,
      `  ==(other) { other is ${c.name} && other.id_ == _id }`,
      `  !=(other) { !(this == other) }`,
    );
  lines.push(
    ...ctorLines(c.name, c.constructors, (x, name) => {
      if (x.where !== "host") return 'Fiber.abort("no constructor body")';
      return `init_(${localCall(`${c.wire}.${name}`, [], x.params)})`;
    }),
  );
  for (const [name, p] of Object.entries(c.props))
    lines.push(...propLines(c.name, name, p, `${c.wire}.${name}`, ["_id"], false, true));
  for (const [name, m] of Object.entries(c.methods))
    lines.push(...methodLines(c.name, name, m, `${c.wire}.${name}`, ["_id"], false, true));
  lines.push(...fragment(c.wren), "}");
  lines.push(`Refs_.registerClass(${wrenString(c.name)}, ${c.name})`);
  return lines.join("\n");
}

function valueSource(v: ValueDesc): string {
  const head = `class ${v.name} is ${v.extends ? v.extends.name : "Value_"} {`;
  const lines = [`// ${v.name}: ${v.description}`, head];
  // Its storage (a Map or its encoded text) is Value_'s, the one base.
  lines.push(`  construct fromMap_(m) { super(m) }`, `  construct fromWire_(w) { super(w) }`);
  const local = v.thread === "vm";
  // A VM constructor with no body stores its params as the fields they
  // name; a host one asks the host for the fields.
  lines.push(
    ...ctorLines(v.name, v.constructors, (c, name) => {
      if (c.where === "host" && local) {
        const invoke = localCall(`${v.wire}.${name}`, [], c.params);
        return `setWire_(${invoke})`;
      }
      if (c.where === "host") {
        const map = Object.entries(c.params)
          .map(([n, ty]) => `${wrenString(n)}: ${encode(n, ty)}`)
          .join(", ");
        return `setMap_(Host.callJSON(${wrenString(`${v.wire}.${name}`)}, {${map}}))`;
      }
      return `setMap_({${Object.keys(v.allFields)
        .map((f) => `${wrenString(f)}: ${Object.hasOwn(c.params, f) ? f : "null"}`)
        .join(", ")}})`;
    }),
  );
  for (const [name, m] of Object.entries(v.statics))
    lines.push(...methodLines(v.name, name, m, `${v.wire}.${name}`, [], true, local));
  for (const [name, p] of Object.entries(v.staticProps))
    lines.push(...propLines(v.name, name, p, `${v.wire}.${name}`, [], true, local));
  for (const [name, f] of Object.entries(v.fields)) {
    lines.push(
      `  // ${v.name}.${name}`,
      `  ${name} { ${decode(`toMap_[${wrenString(name)}]`, f)} }`,
    );
  }
  // A host member receives the value's fields as `self`.
  const self = local ? ["wire_"] : [`"self": toMap_`];
  for (const [name, p] of Object.entries(v.props))
    lines.push(...propLines(v.name, name, p, `${v.wire}.${name}`, self, false, local));
  for (const [name, m] of Object.entries(v.methods))
    lines.push(...methodLines(v.name, name, m, `${v.wire}.${name}`, self, false, local));
  // A record twin's Map stands for the value: a checked annotation naming
  // the class admits it (the fork's Class.admits).
  if (v.record)
    lines.push(
      `  static admits(value) { value is ${v.name} || Refs_.admitsRecord_(value, ${wrenList(v.record.keys)}, ${wrenList(v.record.required)}) }`,
    );
  if (!v.extends && !Object.hasOwn(v.props, "toString"))
    lines.push(`  toString { "%(type.name)%(JSON_.stringify(toMap_))" }`);
  // A value is its fields: two are equal when their fields are.
  if (!v.extends && !Object.hasOwn(v.methods, "=="))
    lines.push(
      `  ==(other) { other is ${v.name} && JSON_.stringify(toMap_) == JSON_.stringify(other.toMap_) }`,
      `  !=(other) { !(this == other) }`,
    );
  lines.push(...fragment(v.wren), "}");
  lines.push(`Refs_.registerClass(${wrenString(v.name)}, ${v.name})`);
  return lines.join("\n");
}

/** Wren source for a set of descriptors, parents before children. Topics
 *  (`defineEvent`) have no Wren side yet; the bus carries them. */
export function emitWren(descs: readonly AnyDesc[]): string {
  const parts: string[] = [];
  const done = new Set<AnyDesc>();
  const visit = (d: AnyDesc) => {
    if (done.has(d)) return;
    done.add(d);
    if (d.kind === "class" || d.kind === "value")
      if (d.extends && d.extends.module === d.module) visit(d.extends);
    if (d.kind === "service") parts.push(serviceSource(d));
    else if (d.kind === "class") parts.push(classSource(d));
    else if (d.kind === "value") parts.push(valueSource(d));
  };
  for (const d of descs) visit(d);
  return parts.join("\n\n") + "\n";
}

/** What a Wren module's own source needs first: the bootstrap's plumbing
 *  (from "main"), and every other module whose classes its types name, so
 *  those classes are registered (`Refs_.cls`) before anything runs. Nothing
 *  is bound into the importer's scope but the plumbing. */
export const PLUMBING = [
  "Host",
  "LocalHost_",
  "LocalRef_",
  "Ensure",
  "JSON_",
  "Refs_",
  "Callbacks_",
  "Answers_",
  "Value_",
] as const;

/** The Wren source of one module: its import header, then the classes of
 *  `descs` that belong to it (parents first). "main" is the program's own
 *  module (an embedder's object model): it gets no plumbing import. */
export function emitWrenModule(descs: readonly AnyDesc[], module: string): string {
  const header: string[] = [];
  if (module !== "main") header.push(`import "main" for ${PLUMBING.join(", ")}`);
  const own = descs.filter((d) => d.kind !== "topic" && d.module === module);
  // A superclass from another module is named in `class X is Y`: bind it.
  const bases = new Map<string, Set<string>>();
  for (const d of own)
    if ((d.kind === "class" || d.kind === "value") && d.extends && d.extends.module !== module) {
      const names = bases.get(d.extends.module) ?? new Set<string>();
      names.add(d.extends.name);
      bases.set(d.extends.module, names);
    }
  // Library classes a VM member names (std/signal's Signal).
  for (const d of own)
    if (d.kind === "class")
      for (const [m, names] of Object.entries(d.wrenImports ?? {})) {
        const set = bases.get(m) ?? new Set<string>();
        for (const n of names) set.add(n);
        bases.set(m, set);
      }
  // Only a module whose classes this one NAMES is imported. Every other
  // class a member reaches crosses by name (`Refs_.cls`, `Refs_.get`), and
  // ClassModules_ loads its module the first time one does: a program
  // compiles only what it uses, and no import cycle runs a module before a
  // class it extends exists (gui/widget-kernel ↔ gui/toolkit).
  for (const [dep, names] of [...bases].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (dep === "main") continue;
    header.push(`import ${wrenString(dep)} for ${[...names].sort().join(", ")}`);
  }
  // A module whose classes bind signals tells the page where a reactive
  // flush begins and ends: the setters the flush posts then land as one
  // batch (sdk/wren/index.ts's post). Idempotent across modules.
  // wren-name-ok: std/signal's Signal class carries the reactive flush hook
  if (bases.get("std/signal")?.has("Signal"))
    header.push(
      "",
      `Signal.hostFlush_ = Fn.new {|phase| Host.postJSON(${wrenString(FLUSH)}, phase) }`,
    );
  return (header.length ? header.join("\n") + "\n\n" : "") + emitWren(own);
}

/** Every class and value a descriptor set reaches through its types (a
 *  service returning `t.handle(TimerHandle)` needs TimerHandle emitted and
 *  dispatched too), in dependency order, the given descriptors included. */
export function reachable(descs: readonly AnyDesc[]): AnyDesc[] {
  const out: AnyDesc[] = [];
  const seen = new Set<unknown>();
  const visitType = (ty: WrenType | undefined): void => {
    if (!ty) return;
    if (ty.cls) visitDesc(ty.cls as ClassDesc | ValueDesc);
    visitType(ty.of);
    // A value's fields are its descriptor's, visited once with it: a value
    // may contain itself (a document block's nested blocks).
    if (ty.type !== "value") for (const f of Object.values(ty.fields ?? {})) visitType(f);
    for (const p of Object.values(ty.params ?? {})) visitType(p);
    for (const a of ty.anyOf ?? []) visitType(a);
  };
  const visitParams = (params: Params) => {
    Object.values(params).forEach(visitType);
  };
  const visitMethod = (m: MethodDesc) => {
    visitParams(m.params);
    visitType(m.returns);
  };
  const visitCtors = (ctors: ClassDesc["constructors"]) => {
    Object.values(ctors).forEach((e) => {
      ctorList(e).forEach((c) => {
        visitParams(c.params);
      });
    });
  };
  const visitDesc = (d: AnyDesc): void => {
    if (seen.has(d) || (d.kind === "class" && d.ref)) return;
    seen.add(d);
    if (d.kind === "service") {
      Object.values(d.methods).forEach(visitMethod);
      Object.values(d.props).forEach((p) => {
        visitType(p.type);
      });
    }
    if (d.kind === "class") {
      if (d.extends) visitDesc(d.extends);
      Object.values(d.props).forEach((p) => {
        visitType(p.type);
      });
      Object.values(d.methods).forEach(visitMethod);
      Object.values(d.events).forEach((e) => {
        visitParams(e.args);
      });
      visitCtors(d.constructors);
    }
    if (d.kind === "value") {
      if (d.extends) visitDesc(d.extends);
      Object.values(d.fields).forEach(visitType);
      Object.values(d.statics).forEach(visitMethod);
      Object.values(d.staticProps).forEach((p) => {
        visitType(p.type);
      });
      Object.values(d.props).forEach((p) => {
        visitType(p.type);
      });
      Object.values(d.methods).forEach(visitMethod);
      visitCtors(d.constructors);
    }
    if (d.kind === "topic") visitParams(d.payload);
    out.push(d);
  };
  descs.forEach(visitDesc);
  return out;
}

/** The generated source with line numbers, for the `[wren-bindings]` debug
 *  dump (`localStorage["yore.wren.bindingsDebug"]="1"`). */
export function debugDump(source: string): string {
  return source
    .split("\n")
    .map((l, i) => `${String(i + 1).padStart(5)}  ${l}`)
    .join("\n");
}

function vmProperty(prop: PropDesc): NonNullable<PropDesc["wren"]> {
  if (!prop.wren) throw new TypeError("Missing Wren property body");
  return prop.wren;
}
