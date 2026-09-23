// The descriptor lint (plan §7): the mechanical half of the naming policy in
// .claude/rules/wren.md § Bindings, plus the shapes the emitter and the
// dispatcher cannot handle. bindings.test.ts runs it over every registered
// descriptor, so a violation is a red `bun test`, not a runtime surprise.
//
// Pure: inspects descriptor values, imports no implementation.

import type { AnyDesc, MethodDesc } from "./define.ts";
import { MAX_FN_PARAMS, eventMethodName } from "./emit-wren.ts";
import { bindingSignatures } from "./signatures.ts";
import type { Params, WrenType } from "./types.ts";

const PASCAL = /^[A-Z][A-Za-z0-9]*$/;
const CAMEL = /^[a-z][A-Za-z0-9]*$/;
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
    if (ty.type === "bytes" && !topLevel)
      out.push(`${where}: t.bytes is only a whole param or return, never nested.`);
    if (ty.type === "void" && !topLevel) out.push(`${where}: t.void is only a return type.`);
    if (ty.type === "fn" && Object.keys(ty.params ?? {}).length > MAX_FN_PARAMS)
      out.push(`${where}: a block takes at most ${MAX_FN_PARAMS} parameters.`);
    if (ty.type === "oneOf") {
      const kinds = (ty.anyOf ?? []).map((a) => a.type);
      if (kinds.some((k) => k === "handle" || k === "value" || k === "fn"))
        out.push(`${where}: t.oneOf alternatives must be plain values (no handle/value/fn).`);
      const wren = (ty.anyOf ?? []).map((a) =>
        a.type === "int" || a.type === "num"
          ? "Num"
          : a.type === "record"
            ? "Map"
            : a.type === "list"
              ? "List"
              : a.type === "bool"
                ? "Bool"
                : "String",
      );
      if (new Set(wren).size !== wren.length)
        out.push(`${where}: t.oneOf alternatives must be different Wren classes.`);
    }
    if (ty.of) checkType(`${where}[]`, ty.of, false);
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
      const ty = params[n]!;
      if (ty.optional) seenOptional = true;
      else if (seenOptional)
        out.push(`${where}: required "${n}" follows an optional parameter; optionals trail.`);
      checkType(`${where}(${n})`, ty, true);
    }
    if (names.filter((n) => params[n]!.type === "bytes").length > 1)
      out.push(`${where}: at most one t.bytes parameter.`);
  };

  const checkMethod = (member: string, m: MethodDesc): void => {
    if (!m.description.trim()) out.push(`${at(member)}: needs a description.`);
    checkParams(at(member), m.params);
    checkType(`${at(member)} returns`, m.returns, true);
  };

  const memberName = (member: string) => {
    if (!CAMEL.test(member) || RESERVED.has(member))
      out.push(`${at(member)}: members are lowerCamel, not reserved, no trailing _.`);
  };

  if (desc.kind === "service") {
    for (const [member, m] of Object.entries(desc.methods)) {
      memberName(member);
      checkMethod(member, m);
    }
  }
  if (desc.kind === "class") {
    const names = new Map<string, string>();
    const claim = (n: string, what: string) => {
      if (names.has(n)) out.push(`${at(n)}: declared as both ${names.get(n)} and ${what}.`);
      names.set(n, what);
    };
    for (const [member, p] of Object.entries(desc.props)) {
      memberName(member);
      claim(member, "a property");
      if (!p.description.trim()) out.push(`${at(member)}: needs a description.`);
      checkType(at(member), p.type, true);
      if (p.type.type === "void" || p.type.type === "bytes")
        out.push(`${at(member)}: a property cannot be ${p.type.type}.`);
    }
    for (const [member, m] of Object.entries(desc.methods)) {
      memberName(member);
      claim(member, "a method");
      checkMethod(member, m);
    }
    for (const [event, e] of Object.entries(desc.events)) {
      if (!PASCAL.test(event)) out.push(`${at(event)}: event names are PascalCase.`);
      claim(eventMethodName(event), `the ${event} event's subscription`);
      if (!e.description.trim()) out.push(`${at(event)}: needs a description.`);
      checkParams(at(event), e.args);
      if (Object.keys(e.args).length > MAX_FN_PARAMS)
        out.push(`${at(event)}: an event carries at most ${MAX_FN_PARAMS} fields.`);
    }
  }
  if (desc.kind === "value") {
    for (const [field, ty] of Object.entries(desc.fields)) {
      memberName(field);
      checkType(at(field), ty, false);
    }
    for (const [member, m] of Object.entries(desc.statics)) {
      memberName(member);
      if (member in desc.fields) out.push(`${at(member)}: a static shares a field's name.`);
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
