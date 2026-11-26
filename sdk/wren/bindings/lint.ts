import { defined } from "../invariants.ts";
// The descriptor lint (plan §7): the mechanical half of the naming policy in
// .claude/rules/wren.md § Bindings, plus the shapes the emitter and the
// dispatcher cannot handle. bindings.test.ts runs it over every registered
// descriptor, so a violation is a red `bun test`, not a runtime surprise.
//
// Pure: inspects descriptor values, imports no implementation.

import { ctorList, type AnyDesc, type Ctors, type MethodDesc, type PropDesc } from "./define.ts";
import { MAX_FN_PARAMS, eventMethodName } from "./emit-wren.ts";
import { bindingSignatures } from "./signatures.ts";
import type { Params, WrenType } from "./types.ts";

const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
/** Wren's overloadable operators (a VM method may be one). */
const OPERATOR = /^(==|!=|<|>|<=|>=|\+|-|\*|\/|%|!|~|&|\||\^|<<|>>|\.\.|\.\.\.|\[\]|\[\]=)$/;
const CAMEL = /^[a-z][A-Za-z0-9]*$/;
const CONSTANT = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
/** Wren's reserved words, plus the wire map's own keys. */
const RESERVED = new Set([
  "as",
  "break",
  "class",
  "construct",
  "continue",
  "else",
  "false",
  "for",
  "foreign",
  "if",
  "import",
  "in",
  "is",
  "null",
  "return",
  "static",
  "super",
  "this",
  "true",
  "var",
  "while",
  "self",
]);

/** Problems with one descriptor, as readable sentences (empty = clean). */
export function lintDescriptor(desc: AnyDesc): string[] {
  const out: string[] = [];
  const name = desc.kind === "topic" ? desc.topic : desc.name;
  const at = (member: string) => `${name}.${member}`;

  if (desc.kind !== "topic" && !PASCAL.test(desc.name))
    out.push(`${name}: class names are PascalCase.`);
  if (!desc.description.trim()) out.push(`${name}: needs a description.`);

  const checkType = (where: string, ty: WrenType, topLevel: boolean): void => {
    if (ty.type === "enum" && (ty.options ?? []).length < 2)
      out.push(`${where}: an enum needs at least two options.`);
    if (ty.type === "void" && !topLevel) out.push(`${where}: t.void is only a return type.`);
    if (ty.type === "fn" && Object.keys(ty.params ?? {}).length > MAX_FN_PARAMS)
      out.push(`${where}: a block takes at most ${String(MAX_FN_PARAMS)} parameters.`);
    if (ty.type === "oneOf") {
      const kinds = (ty.anyOf ?? []).map((a) => a.type);
      if (kinds.some((k) => k === "fn"))
        out.push(`${where}: t.oneOf alternatives must be plain values, values or handles (no fn).`);
      const wren = (ty.anyOf ?? []).map((a) =>
        a.type === "int" || a.type === "num"
          ? "Num"
          : a.type === "record"
            ? "Map"
            : a.type === "list"
              ? "List"
              : a.type === "bool"
                ? "Bool"
                : a.type === "handle" || a.type === "value"
                  ? defined(a.cls, "a.cls must exist").name
                  : "String",
      );
      if (new Set(wren).size !== wren.length)
        out.push(`${where}: t.oneOf alternatives must be different Wren classes.`);
    }
    if (ty.of) checkType(`${where}[]`, ty.of, false);
    // A value's fields are linted with its own descriptor (it may contain itself).
    if (ty.type !== "value")
      for (const [k, f] of Object.entries(ty.fields ?? {})) checkType(`${where}.${k}`, f, false);
    for (const [k, p] of Object.entries(ty.params ?? {})) checkType(`${where}(${k})`, p, false);
    for (const a of ty.anyOf ?? []) checkType(where, a, false);
  };

  const checkParams = (where: string, params: Params): void => {
    const names = Object.keys(params);
    let seenOptional = false;
    for (const n of names) {
      if (!CAMEL.test(n) || RESERVED.has(n))
        out.push(`${where}: parameter "${n}" must be a lowerCamel, non-reserved name.`);
      const ty = defined(params[n], "required params[n]");
      if (ty.optional) seenOptional = true;
      else if (seenOptional)
        out.push(`${where}: required "${n}" follows an optional parameter; optionals trail.`);
      checkType(`${where}(${n})`, ty, true);
    }
    if (names.filter((n) => defined(params[n], "required params[n]").type === "bytes").length > 1)
      out.push(`${where}: at most one t.bytes parameter.`);
  };

  const checkMethod = (member: string, m: MethodDesc): void => {
    if (!m.description.trim()) out.push(`${at(member)}: needs a description.`);
    checkParams(at(member), m.params);
    checkType(`${at(member)} returns`, m.returns, true);
    if (m.where === "vm" && !m.wren?.trim()) out.push(`${at(member)}: a VM member needs a body.`);
    if (m.after !== undefined && (m.where !== "host" || !m.fluent || !m.after.trim()))
      out.push(`${at(member)}: only a fluent host method has statements to run after it.`);
  };

  /** Public members are lowerCamel; an internal one ends in `_`; a VM
   *  method may be an operator (`==`), and a host instance method the
   *  subscript (`[]`). */
  const memberName = (member: string, internal = false, operator = false) => {
    if (operator && OPERATOR.test(member)) return;
    const bare = internal ? member.replace(/_$/, "") : member;
    if (internal && !member.endsWith("_"))
      out.push(`${at(member)}: an internal member's name ends in _.`);
    else if (!CAMEL.test(bare) || RESERVED.has(bare))
      out.push(`${at(member)}: members are lowerCamel, not reserved, no trailing _.`);
  };

  const checkProp = (member: string, p: PropDesc): void => {
    memberName(member, p.internal === true);
    if (!p.description.trim()) out.push(`${at(member)}: needs a description.`);
    checkType(at(member), p.type, true);
    if (p.type.type === "void" || p.type.type === "bytes")
      out.push(`${at(member)}: a property cannot be ${p.type.type}.`);
    if (p.where === "vm") {
      if (!p.wren?.get.trim()) out.push(`${at(member)}: a VM property needs a getter body.`);
      if (!p.readOnly && !p.wren?.set?.trim())
        out.push(`${at(member)}: a settable VM property needs a setter body.`);
      if (p.readOnly && p.wren?.set) out.push(`${at(member)}: a read-only property has no setter.`);
    }
    const d = p.design;
    if (d) {
      if (!d.label.trim()) out.push(`${at(member)}: a design row needs a label.`);
      if (d.min !== undefined && d.max !== undefined && d.min > d.max)
        out.push(`${at(member)}: design min is above max.`);
      if (d.options && p.type.type === "enum") {
        const values = d.options.map((o) => o.value);
        if (values.join("\n") !== (p.type.options ?? []).join("\n"))
          out.push(`${at(member)}: design options must be the enum's options, in order.`);
      }
    } else if (p.where === "design") out.push(`${at(member)}: a design-only prop needs design.`);
  };

  const checkCtors = (ctors: Ctors): void => {
    for (const [member, entry] of Object.entries(ctors)) {
      memberName(member);
      for (const c of ctorList(entry)) {
        if (!c.description.trim()) out.push(`${at(member)}: needs a description.`);
        checkParams(at(member), c.params);
        // A VM constructor is Wren the class builds itself with; a host one
        // (a widget's `new`) asks the host for the object.
        if (desc.kind === "class" && c.where === "vm" && !c.wren?.trim())
          out.push(`${at(member)}: a class constructor needs a body.`);
      }
    }
  };

  if (desc.kind === "service") {
    for (const [member, c] of Object.entries(desc.constants)) {
      // Constants keep their TypeScript spelling: UPPER_SNAKE (`YoreNet.TOPIC_NETWORK_STATE`,
      // like the hand-written `Runtime.NAME`) or lowerCamel.
      if (!CONSTANT.test(member)) memberName(member);
      if (!c.description.trim()) out.push(`${at(member)}: needs a description.`);
    }
    for (const [member, p] of Object.entries(desc.props)) checkProp(member, p);
    for (const [member, m] of Object.entries(desc.methods)) {
      memberName(member, m.internal === true);
      checkMethod(member, m);
    }
  }
  if (desc.kind === "class") {
    const names = new Map<string, string>();
    const claim = (n: string, what: string) => {
      if (names.has(n)) out.push(`${at(n)}: declared as both ${String(names.get(n))} and ${what}.`);
      names.set(n, what);
    };
    checkCtors(desc.constructors);
    for (const [member, p] of Object.entries(desc.props)) {
      claim(member, "a property");
      checkProp(member, p);
    }
    for (const [member, m] of Object.entries(desc.methods)) {
      // A host-backed instance method may be the subscript
      // (`@wren-operator []`): `object[index]` with one required index.
      const subscript = member === "[]" && m.where === "host";
      memberName(member, m.internal === true, m.where === "vm" || subscript);
      if (subscript) {
        const params = Object.values(m.params);
        if (params.length !== 1 || defined(params[0], "required params[0]").optional)
          out.push(`${at(member)}: a subscript takes exactly one required index.`);
      }
      // A fluent setter shares its name with the property it backs
      // (`text(v)` under `text=`): Wren tells `text`, `text=(_)` and
      // `text(_)` apart, and the property is sugar over the method.
      const backs = m.fluent && desc.props[member]?.where === "vm";
      if (!backs) claim(member, "a method");
      checkMethod(member, m);
    }
    for (const [event, e] of Object.entries(desc.events)) {
      if (!PASCAL.test(event)) out.push(`${at(event)}: event names are PascalCase.`);
      claim(eventMethodName(event), `the ${event} event's subscription`);
      if (!e.description.trim()) out.push(`${at(event)}: needs a description.`);
      checkParams(at(event), e.args);
      if (Object.keys(e.args).length > MAX_FN_PARAMS)
        out.push(`${at(event)}: an event carries at most ${String(MAX_FN_PARAMS)} fields.`);
    }
  }
  if (desc.kind === "value") {
    checkCtors(desc.constructors);
    for (const [field, ty] of Object.entries(desc.fields)) {
      // A field whose name ends in _ is internal: on the wire, never documented.
      memberName(field, field.endsWith("_"));
      checkType(at(field), ty, false);
    }
    for (const [member, m] of Object.entries(desc.statics)) {
      memberName(member);
      if (Object.hasOwn(desc.fields, member))
        out.push(`${at(member)}: a static shares a field's name.`);
      checkMethod(member, m);
    }
    for (const [member, p] of Object.entries(desc.staticProps)) {
      if (Object.hasOwn(desc.fields, member))
        out.push(`${at(member)}: a static property shares a field's name.`);
      if (!p.readOnly) out.push(`${at(member)}: a static property of a value is read-only.`);
      checkProp(member, p);
    }
    for (const [member, p] of Object.entries(desc.props)) {
      if (Object.hasOwn(desc.fields, member))
        out.push(`${at(member)}: a property shares a field's name.`);
      checkProp(member, p);
    }
    for (const [member, m] of Object.entries(desc.methods)) {
      memberName(member, m.internal === true, true);
      checkMethod(member, m);
    }
  }
  if (desc.kind === "topic") checkParams(name, desc.payload);

  // Name + arity must be unique: Wren would silently keep the last one.
  const seen = new Set<string>();
  for (const s of bindingSignatures(desc)) {
    if (seen.has(s.signature)) out.push(`${name}: two members share the signature ${s.signature}.`);
    seen.add(s.signature);
  }
  return out;
}
