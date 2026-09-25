// Descriptor → the member models Help and the editors read, so neither has to
// parse generated Wren back out of the bootstrap:
//   - `bindingClass` is the shape Help's reference builds a class page from
//     (sdk/wren/reference.ts `WrenClass`), members keyed by the canonical
//     signature docs/wren/**.md headings use;
//   - `bindingObjectModel` is an app's object-model class
//     (sdk/system/scripting/internal/object-model-doc.ts): Help's "<App> Object Model" pages
//     and the app's own completion and hover docs, with every description;
//   - `bindingCompletionSymbols` feeds Scribe's (and Wrench's) completion
//     scope, each member carrying its descriptor description as hover info;
//   - `designRows` is a designer's Properties-grid rows (Wrench's).

import type { CodeEditorCompletionMember, CodeEditorCompletionSymbol } from "../../gui/toolkit.ts";
import type {
  ObjectModelClass,
  ObjectModelMember,
} from "../../system/scripting/internal/object-model-doc.ts";
import {
  lineage,
  type AnyDesc,
  type ClassDesc,
  type DesignRow,
  type PropDesc,
  type PropDesign,
  type ServiceDesc,
  type ValueDesc,
} from "./define.ts";
import { bindingSignatures, type BindingSignature } from "./signatures.ts";
import type { WrenType } from "./types.ts";

export interface BindingMember {
  readonly signature: string;
  readonly display: string;
  readonly kind: "constructor" | "method" | "getter" | "setter" | "operator";
  readonly isStatic: boolean;
}

export interface BindingClass {
  readonly name: string;
  readonly superclass: string | null;
  readonly isForeign: false;
  readonly description: string;
  readonly members: BindingMember[];
}

type Classy = ServiceDesc | ClassDesc | ValueDesc;

export function bindingClass(desc: Classy): BindingClass {
  return {
    name: desc.name,
    superclass: desc.kind !== "service" && desc.extends ? desc.extends.name : null,
    isForeign: false,
    description: desc.description,
    members: bindingSignatures(desc).map(({ signature, display, kind, isStatic }) => ({
      signature,
      display,
      // A constant reads like a static getter.
      kind: kind === "constant" ? "getter" : kind,
      isStatic,
    })),
  };
}

/** The member's name as completion offers it (`move`, `==`, `new`). */
function memberName(s: BindingSignature): string {
  return s.display.replace(/\(.*$/, "");
}

/** One completion symbol per class. Arity overloads collapse to one row;
 *  setters are offered through their getter. */
export function bindingCompletionSymbols(descs: readonly AnyDesc[]): CodeEditorCompletionSymbol[] {
  return descs.flatMap((desc): CodeEditorCompletionSymbol[] => {
    if (desc.kind === "topic") return [];
    return [
      {
        name: desc.name,
        kind: "class",
        info: desc.description,
        members: completionMembers(bindingSignatures(desc)),
      },
    ];
  });
}

/** Completion rows for a member list: one per name, no setters, no
 *  operators. */
export function completionMembers(
  signatures: readonly BindingSignature[],
): CodeEditorCompletionMember[] {
  const members: CodeEditorCompletionMember[] = [];
  const seen = new Set<string>();
  for (const s of signatures) {
    if (s.kind === "setter" || s.kind === "operator") continue;
    const name = memberName(s);
    if (seen.has(name)) continue;
    seen.add(name);
    members.push({
      name,
      kind: s.kind === "getter" || s.kind === "constant" ? "property" : "method",
      detail: s.typed,
      ...(s.description ? { info: s.description } : {}),
    });
  }
  return members;
}

/** Every public signature of a class and its ancestors (a subclass's own
 *  member hides an ancestor's of the same signature). */
export function inheritedSignatures(desc: ClassDesc | ValueDesc): BindingSignature[] {
  const chain: (ClassDesc | ValueDesc)[] = [];
  for (let d: ClassDesc | ValueDesc | null = desc; d; d = d.extends) chain.unshift(d);
  const out = new Map<string, BindingSignature>();
  for (const d of chain) {
    for (const s of bindingSignatures(d)) {
      // Constructors are not inherited in Wren.
      if (s.kind === "constructor" && d !== desc) continue;
      out.delete(s.signature);
      out.set(s.signature, s);
    }
  }
  return [...out.values()];
}

/** An app object model's class (Help's "<App> Object Model" pages, the
 *  editor's completion and hover): every public member with its
 *  description — inherited ones too, since a page is the whole class a
 *  program uses — one row per setter-less name. `events` adds rows the app
 *  names its own way (Wrench's `button1_Click(e)` handlers). */
export function bindingObjectModel(
  desc: Classy,
  opts: {
    readonly group: ObjectModelClass["group"];
    readonly name?: string;
    readonly description?: string;
    readonly events?: readonly ObjectModelMember[];
  },
): ObjectModelClass {
  const signatures = desc.kind === "service" ? bindingSignatures(desc) : inheritedSignatures(desc);
  const members: ObjectModelMember[] = [];
  for (const s of signatures) {
    if (s.kind === "setter") continue;
    const name = memberName(s);
    members.push({
      name,
      kind: s.kind === "constant" ? "constant" : s.kind === "getter" ? "property" : "method",
      signature: s.display,
      description: s.description,
      ...(s.readOnly && s.kind !== "constant" ? { readOnly: true } : {}),
      ...(s.value !== undefined ? { value: s.value } : {}),
      ...(s.isStatic ? { isStatic: true } : {}),
    });
  }
  return {
    name: opts.name ?? desc.name,
    group: opts.group,
    description: opts.description ?? desc.description,
    members: [...members, ...(opts.events ?? [])],
  };
}

// ── Design rows ──────────────────────────────────────────────────────────

/** One Properties-grid row, derived from a prop and its design metadata. */
export interface DesignRowSpec {
  readonly key: string;
  readonly label: string;
  readonly row: DesignRow;
  readonly description: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  /** A colour row whose value may be null (follow the theme). */
  readonly theme?: boolean;
  readonly exclusive?: true | "container";
}

/** The editor a prop's type implies when its design does not say. */
function rowOf(type: WrenType, design: PropDesign): DesignRow {
  if (design.row) return design.row;
  switch (type.type) {
    case "num":
    case "int":
      return "number";
    case "bool":
      return "boolean";
    case "enum":
      return "enum";
    case "color":
      return "color";
    case "path":
      return "path";
    case "list":
      return "list";
    case "value":
      return type.cls?.name === "Font" ? "font" : type.cls?.name === "Color" ? "color" : "text";
    default:
      return "text";
  }
}

/** The designable props of a class and its ancestors, root first: every
 *  prop that carries `design` metadata, keyed as the Properties grid is. */
export function designProps(desc: ClassDesc): [string, PropDesc & { design: PropDesign }][] {
  const out = new Map<string, PropDesc & { design: PropDesign }>();
  for (const c of lineage(desc))
    for (const [key, p] of Object.entries(c.props))
      if (p.design) out.set(key, p as PropDesc & { design: PropDesign });
  return [...out];
}

/** The Properties-grid rows of a class (and its ancestors). */
export function designRows(desc: ClassDesc): DesignRowSpec[] {
  return designProps(desc).map(([key, p]) => {
    const d = p.design;
    const row = rowOf(p.type, d);
    const options =
      d.options ??
      (p.type.type === "enum"
        ? (p.type.options ?? []).map((v) => ({ value: v, label: v }))
        : undefined);
    return {
      key,
      label: d.label,
      row,
      description: d.description ?? p.description,
      ...(d.min !== undefined ? { min: d.min } : {}),
      ...(d.max !== undefined ? { max: d.max } : {}),
      ...(d.step !== undefined ? { step: d.step } : {}),
      ...(row === "enum" && options ? { options } : {}),
      ...(row === "color" ? { theme: p.type.optional === true } : {}),
      ...(d.exclusive ? { exclusive: d.exclusive } : {}),
    };
  });
}
