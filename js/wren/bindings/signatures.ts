// Descriptor → member signatures: Wren's canonical arity spelling (the same
// one Help keys docs/wren/**.md by — `static read(_)`, `caption=(_)`), the
// display form with parameter names, the host method it reaches, and a typed
// one-liner. model.ts builds Help's member lists and Scribe's completions from
// these; `signaturesMarkdown` is the committed docs/wren/SIGNATURES.md snapshot
// (scripts/build-wren-signatures.mjs, checked in `bun run typecheck`).

import type { AnyDesc, MethodDesc, ValueDesc } from "./define.ts";
import { eventMethodName } from "./emit-wren.ts";
import { typeLabel, type Params, type WrenType } from "./types.ts";

export type SignatureKind = "method" | "getter" | "setter";

export interface BindingSignature {
  /** Canonical, e.g. `static read(_)`, `caption=(_)`, `count`. */
  readonly signature: string;
  /** With parameter names, e.g. `read(path)`. */
  readonly display: string;
  readonly kind: SignatureKind;
  readonly isStatic: boolean;
  /** The host method, or null for members answered in the VM (value fields). */
  readonly wire: string | null;
  /** `read(path: path) → string`. */
  readonly typed: string;
  readonly description: string;
}

function arities(params: Params): string[][] {
  const names = Object.keys(params);
  let required = names.length;
  while (required > 0 && params[names[required - 1]!]!.optional) required--;
  const out: string[][] = [];
  for (let n = required; n <= names.length; n++) out.push(names.slice(0, n));
  return out;
}

function typedParams(params: Params, names: readonly string[]): string {
  return names.map((n) => `${n}: ${typeLabel(params[n]!)}`).join(", ");
}

function returns(type: WrenType): string {
  return type.type === "void" ? "" : ` → ${typeLabel(type)}`;
}

function methodSignatures(
  name: string,
  m: MethodDesc,
  wire: string,
  isStatic: boolean,
): BindingSignature[] {
  return arities(m.params).map((names) => ({
    signature: `${isStatic ? "static " : ""}${name}(${names.map(() => "_").join(",")})`,
    display: `${name}(${names.join(", ")})`,
    kind: "method",
    isStatic,
    wire,
    typed: `${name}(${typedParams(m.params, names)})${returns(m.returns)}`,
    description: m.description,
  }));
}

/** Every public member a descriptor puts on its Wren class, in emit order. */
export function bindingSignatures(desc: AnyDesc): BindingSignature[] {
  switch (desc.kind) {
    case "service":
      return Object.entries(desc.methods).flatMap(([name, m]) =>
        methodSignatures(name, m, `${desc.wire}.${name}`, true),
      );
    case "class": {
      const out: BindingSignature[] = [];
      for (const [name, p] of Object.entries(desc.props)) {
        out.push({
          signature: name,
          display: name,
          kind: "getter",
          isStatic: false,
          wire: `${desc.wire}.${name}`,
          typed: `${name}: ${typeLabel(p.type)}${p.readOnly ? " (read-only)" : ""}`,
          description: p.description,
        });
        if (!p.readOnly)
          out.push({
            signature: `${name}=(_)`,
            display: `${name}=(value)`,
            kind: "setter",
            isStatic: false,
            wire: `${desc.wire}.${name}=`,
            typed: `${name}=(value: ${typeLabel(p.type)})`,
            description: p.description,
          });
      }
      for (const [name, m] of Object.entries(desc.methods))
        out.push(...methodSignatures(name, m, `${desc.wire}.${name}`, false));
      for (const [name, e] of Object.entries(desc.events)) {
        const method = eventMethodName(name);
        out.push({
          signature: `${method}(_)`,
          display: `${method}(fn)`,
          kind: "method",
          isStatic: false,
          wire: `${desc.wire}.${method}`,
          typed: `${method}(fn: Fn(${Object.keys(e.args).join(", ")}))`,
          description: e.description,
        });
      }
      return out;
    }
    case "value":
      return [
        ...Object.entries(desc.statics).flatMap(([name, m]) =>
          methodSignatures(name, m, `${desc.wire}.${name}`, true),
        ),
        ...fieldSignatures(desc),
      ];
    case "topic":
      return [];
  }
}

function fieldSignatures(desc: ValueDesc): BindingSignature[] {
  return Object.entries(desc.fields).map(([name, f]) => ({
    signature: name,
    display: name,
    kind: "getter" as const,
    isStatic: false,
    wire: null,
    typed: `${name}: ${typeLabel(f)}`,
    description: "",
  }));
}

function heading(desc: AnyDesc): string {
  switch (desc.kind) {
    case "service":
      return `## ${desc.name} (service)`;
    case "class":
      return `## ${desc.name} (class${desc.extends ? ` is ${desc.extends.name}` : ""})`;
    case "value":
      return `## ${desc.name} (value${desc.extends ? ` is ${desc.extends.name}` : ""})`;
    case "topic":
      return `## ${desc.topic} (bus topic)`;
  }
}

/** docs/wren/SIGNATURES.md: one line per Wren member, grouped by class. A
 *  binding change shows up here as a one-line diff in review, and a
 *  removed or re-spelled member (which would break a user's droplet) is
 *  visible before it merges. */
export function signaturesMarkdown(descs: readonly AnyDesc[]): string {
  const lines = [
    "# Wren binding signatures",
    "",
    "Generated from the binding descriptors by `bun scripts/build-wren-signatures.mjs`;",
    "`bun run typecheck` fails when it is stale. Edit the descriptor, then regenerate —",
    "never this file. Each line is the canonical Wren signature, the host method it",
    "reaches, and its types. See `.claude/rules/wren.md` § Bindings.",
    "",
  ];
  for (const desc of descs) {
    lines.push(heading(desc), "", desc.description, "");
    if (desc.kind === "topic") {
      for (const [k, ty] of Object.entries(desc.payload))
        lines.push(`- \`${k}: ${typeLabel(ty)}\``);
      lines.push("");
      continue;
    }
    for (const s of bindingSignatures(desc)) {
      const wire = s.wire ? ` → \`${s.wire}\`` : "";
      const said = s.description ? ` ${s.description}` : "";
      lines.push(`- \`${s.signature}\`${wire} — \`${s.typed}\`.${said}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
