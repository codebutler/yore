import { defined as checkedInvariant } from "../invariants.ts";
// Descriptor → member signatures: Wren's canonical arity spelling (the same
// one Help keys docs/wren/**.md by — `static read(_)`, `caption=(_)`), the
// display form with parameter names, the host method it reaches, and a typed
// one-liner. model.ts builds Help's member lists and Scribe's completions from
// these; `signaturesMarkdown` is the committed docs/wren/SIGNATURES.md snapshot
// (scripts/build-wren-bindings.mjs, checked in `bun run typecheck`).
//
// Internal members (plumbing, `name_`) and design-only props (no Wren
// member) have no signature: nothing public names them.

import {
  ctorList,
  type AnyDesc,
  type ClassDesc,
  type ConstDesc,
  type MethodDesc,
  type PropDesc,
  type ValueDesc,
} from "./define.ts";
import { eventMethodName } from "./emit-wren.ts";
import { typeLabel, type Params, type WrenType } from "./types.ts";
import { fromWrenType } from "../typing/binding.ts";
import { nonNull, type Type } from "../typing/model.ts";
import { printType } from "../typing/print.ts";

export type SignatureKind =
  | "constructor"
  | "method"
  | "getter"
  | "setter"
  | "operator"
  | "constant";

export interface BindingSignature {
  /** Canonical, e.g. `static read(_)`, `caption=(_)`, `count`. */
  readonly signature: string;
  /** With parameter names, e.g. `read(path)`. */
  readonly display: string;
  readonly kind: SignatureKind;
  readonly isStatic: boolean;
  /** The host method, or null for members answered in the VM. */
  readonly wire: string | null;
  /** `read(path: path) → string`. */
  readonly typed: string;
  readonly description: string;
  /** Markdown after the description: prose and `@example` fences. */
  readonly docs?: string;
  /** A property code cannot assign (its getter). */
  readonly readOnly?: boolean;
  /** A constant's Wren value, as source. */
  readonly value?: string;
}

const OPERATOR = /^[^A-Za-z_]/;

function arities(params: Params): string[][] {
  const names = Object.keys(params);
  let required = names.length;
  while (
    required > 0 &&
    checkedInvariant(
      params[checkedInvariant(names[required - 1], "required names[required - 1]")],
      "required parameter",
    ).optional
  )
    required--;
  const out: string[][] = [];
  for (let n = required; n <= names.length; n++) out.push(names.slice(0, n));
  return out;
}

/** A binding type in the annotation notation (T7), the one spelling hover,
 *  Help and SIGNATURES.md share. A parameter prints without its `or Null`:
 *  a trailing optional is the shorter arity, which is its own signature. A
 *  descriptor the type model cannot place keeps its wire label. */
function notation(w: WrenType, param = false): string {
  // A `t.text` takes any value's text and gives back the text.
  if (!param && w.type === "text") return w.optional ? "String or Null" : "String";
  let type: Type;
  try {
    type = fromWrenType(w);
  } catch {
    return typeLabel(w);
  }
  return printType(param ? (nonNull(type) ?? type) : type);
}

function typedParams(params: Params, names: readonly string[]): string {
  return names
    .map((n) => `${n} as ${notation(checkedInvariant(params[n], "required params[n]"), true)}`)
    .join(", ");
}

function returns(type: WrenType): string {
  return type.type === "void" ? "" : ` as ${notation(type)}`;
}

/** A generic method's own parameters: `(of T)`. */
function ofParams(m: MethodDesc): string {
  return m.typeParams?.length
    ? `(of ${m.typeParams.map((p) => (p.bound ? `${p.name} as ${p.bound}` : p.name)).join(", ")})`
    : "";
}

function methodSignatures(
  name: string,
  m: MethodDesc,
  wire: string,
  isStatic: boolean,
): BindingSignature[] {
  if (m.internal) return [];
  const operator = OPERATOR.test(name);
  // The subscript is Wren's `[_]`, written `[name]`, not a call of `[]`.
  const subscript = name === "[]";
  return arities(m.params).map((names) => ({
    signature: subscript
      ? `[${names.map(() => "_").join(",")}]`
      : `${isStatic ? "static " : ""}${name}(${names.map(() => "_").join(",")})`,
    display: subscript ? `[${names.join(", ")}]` : `${name}(${names.join(", ")})`,
    kind: operator ? "operator" : "method",
    isStatic,
    wire: m.where === "host" ? wire : null,
    typed: subscript
      ? `[${typedParams(m.params, names)}]${returns(m.returns)}`
      : `${name}${ofParams(m)}(${typedParams(m.params, names)})${returns(m.returns)}`,
    description: m.description,
    ...(m.docs ? { docs: m.docs } : {}),
  }));
}

function propSignatures(
  name: string,
  p: PropDesc,
  wire: string,
  isStatic: boolean,
): BindingSignature[] {
  if (p.internal || p.where === "design") return [];
  const prefix = isStatic ? "static " : "";
  const host = p.where === "host";
  const out: BindingSignature[] = [
    {
      signature: `${prefix}${name}`,
      display: name,
      kind: "getter",
      isStatic,
      wire: host ? wire : null,
      // A read is typed by what the property gives back.
      typed: `${name} as ${notation(p.reads ?? p.type)}${p.readOnly ? " (read-only)" : ""}`,
      description: p.description,
      ...(p.docs ? { docs: p.docs } : {}),
      ...(p.readOnly ? { readOnly: true } : {}),
    },
  ];
  if (!p.readOnly)
    out.push({
      signature: `${prefix}${name}=(_)`,
      display: `${name}=(value)`,
      kind: "setter",
      isStatic,
      wire: host ? `${wire}=` : null,
      // A bindable property's setter also takes what binds it (F16 § 2.1).
      // A setter has no shorter arity to stand for null: an optional
      // property's setter takes Null, and says so (a `t.text` takes any
      // value, Printable, as a parameter does).
      typed: `${name}=(value as ${notation(p.type, p.type.type === "text")}${p.bind ? ` or ${notation({ type: "any", follows: p.type })}` : ""})`,
      description: p.description,
    });
  return out;
}

function ctorSignatures(ctors: ClassDesc["constructors"]): BindingSignature[] {
  return Object.entries(ctors).flatMap(([name, entry]) =>
    ctorList(entry).flatMap((c) =>
      arities(c.params).map((names) => ({
        signature: `static ${name}(${names.map(() => "_").join(",")})`,
        display: `${name}(${names.join(", ")})`,
        kind: "constructor" as const,
        isStatic: true,
        wire: null,
        typed: `${name}(${typedParams(c.params, names)})`,
        description: c.description,
        ...(c.docs ? { docs: c.docs } : {}),
      })),
    ),
  );
}

function constSignature(name: string, c: ConstDesc): BindingSignature {
  const value =
    c.value === null
      ? "null"
      : typeof c.value === "string"
        ? JSON.stringify(c.value)
        : String(c.value);
  return {
    signature: `static ${name}`,
    display: name,
    kind: "constant",
    isStatic: true,
    wire: null,
    typed: `${name} = ${value}`,
    description: c.description,
    readOnly: true,
    value,
  };
}

/** Every public member a descriptor puts on its Wren class, in emit order. */
export function bindingSignatures(desc: AnyDesc): BindingSignature[] {
  switch (desc.kind) {
    case "service":
      return [
        ...Object.entries(desc.constants).map(([name, c]) => constSignature(name, c)),
        ...Object.entries(desc.props).flatMap(([name, p]) =>
          propSignatures(name, p, `${desc.wire}.${name}`, true),
        ),
        ...Object.entries(desc.methods).flatMap(([name, m]) =>
          methodSignatures(name, m, `${desc.wire}.${name}`, true),
        ),
      ];
    case "class": {
      const out: BindingSignature[] = [...ctorSignatures(desc.constructors)];
      for (const [name, p] of Object.entries(desc.props))
        out.push(...propSignatures(name, p, `${desc.wire}.${name}`, false));
      for (const [name, m] of Object.entries(desc.methods))
        out.push(...methodSignatures(name, m, `${desc.wire}.${name}`, false));
      for (const [name, e] of Object.entries(desc.events)) {
        if (!e.subscribable) continue;
        const method = eventMethodName(name);
        out.push({
          signature: `${method}(_)`,
          display: `${method}(fn)`,
          kind: "method",
          isStatic: false,
          wire: desc.listeners === "host" ? `${desc.wire}.${method}` : null,
          typed: `${method}(fn as Fn(${Object.values(e.args)
            .map((a) => notation(a))
            .join(", ")}))`,
          description: e.description,
        });
      }
      return out;
    }
    case "value":
      return [
        ...ctorSignatures(desc.constructors),
        ...Object.entries(desc.statics).flatMap(([name, m]) =>
          methodSignatures(name, m, `${desc.wire}.${name}`, true),
        ),
        ...Object.entries(desc.staticProps).flatMap(([name, p]) =>
          propSignatures(name, p, `${desc.wire}.${name}`, true),
        ),
        ...fieldSignatures(desc),
        ...Object.entries(desc.props).flatMap(([name, p]) =>
          propSignatures(name, p, `${desc.wire}.${name}`, false),
        ),
        ...Object.entries(desc.methods).flatMap(([name, m]) =>
          methodSignatures(name, m, `${desc.wire}.${name}`, false),
        ),
      ];
    case "topic":
      return [];
  }
}

function fieldSignatures(desc: ValueDesc): BindingSignature[] {
  // An internal field (`pages_`) crosses the wire and is no public member.
  const fields = Object.entries(desc.fields).filter(([name]) => !name.endsWith("_"));
  return fields.map(([name, f]) => ({
    signature: name,
    display: name,
    kind: "getter" as const,
    isStatic: false,
    wire: null,
    typed: `${name} as ${notation(f)}`,
    description: desc.fieldDocs[name] ?? "",
    readOnly: true,
  }));
}

function heading(desc: AnyDesc): string {
  const from = desc.kind !== "topic" && desc.module !== "main" ? `, import "${desc.module}"` : "";
  switch (desc.kind) {
    case "service":
      return `## ${desc.name} (service${from})`;
    case "class":
      return `## ${desc.name} (class${desc.extends ? ` is ${desc.extends.name}` : ""}${from})`;
    case "value":
      return `## ${desc.name} (value${desc.extends ? ` is ${desc.extends.name}` : ""}${from})`;
    case "topic":
      return `## ${desc.topic} (bus topic)`;
  }
}

/** docs/wren/SIGNATURES.md: one line per Wren member, grouped by class. A
 *  binding change shows up here as a one-line diff in review, and a
 *  removed or re-spelled member (which would break a user's droplet) is
 *  visible before it merges. A member answered in the VM has no host
 *  method: its line says `(Wren)`. */
export function signaturesMarkdown(descs: readonly AnyDesc[]): string {
  const lines = [
    "# Wren binding signatures",
    "",
    "Generated by `bun run build:wren-bindings` from the TypeScript source (JSDoc and",
    "`@wren-*` tags) and the descriptor sets not generated yet; `bun run typecheck` fails",
    "when it is stale. Change the TypeScript, then regenerate — never this file. Each",
    "line is the canonical Wren signature, the host method it reaches (`(Wren)`:",
    "answered in the VM), and its types. See `.claude/rules/wren.md` § Bindings.",
    "",
  ];
  for (const desc of descs) {
    lines.push(heading(desc), "", desc.description, "");
    if (desc.kind === "topic") {
      for (const [k, ty] of Object.entries(desc.payload))
        lines.push(`- \`${k} as ${notation(ty)}\``);
      lines.push("");
      continue;
    }
    for (const s of bindingSignatures(desc)) {
      const wire = s.wire
        ? ` → \`${s.wire}\``
        : s.kind === "getter" && desc.kind === "value" && Object.hasOwn(desc.fields, s.signature)
          ? ""
          : " (Wren)";
      const said = s.description ? ` ${s.description}` : "";
      lines.push(`- \`${s.signature}\`${wire} — \`${s.typed}\`.${said}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
