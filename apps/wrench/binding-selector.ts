// Source choices come from the same typed scope as expression completion.
import type { WrenLanguageService } from "../../sdk/wren/language/service.ts";
import type { FormDoc } from "../../sdk/wren/runtime/form-model.ts";

export interface BindingSource {
  readonly object: string;
  readonly property: string;
  /** A direct binding may return the cell itself (and can then be two-way). */
  readonly expression: string;
  /** A transform receives the value inside a cell. */
  readonly valueExpression: string;
  readonly writable: boolean;
}

export function bindingSources(
  doc: FormDoc,
  scope: ReturnType<WrenLanguageService["completionScope"]>,
): BindingSource[] {
  const types = new Map((scope.types ?? []).map((t) => [t.name, t.members]));
  const self = scope.symbols.find((s) => s.name === "this");
  const members = self?.type ? (types.get(self.type) ?? []) : (self?.members ?? []);
  const names = new Set([...doc.controls, ...(doc.tray ?? [])].map((o) => o.name));
  const roots = [
    ...members.filter((m) => m.kind === "property" && names.has(m.name)),
    ...scope.symbols.filter((s) => s.name === "item" || s.name === "index"),
  ];
  const out: BindingSource[] = [];
  const add = (object: string, property: string, expression: string, type?: string) => {
    const cell = /^instance:(Signal|Computed)(?:\(|$)/.test(type ?? "");
    out.push({
      object,
      property,
      expression,
      valueExpression: cell ? `${expression}.value` : expression,
      writable: /^instance:Signal(?:\(|$)/.test(type ?? ""),
    });
  };
  for (const root of roots) {
    if (/^instance:(Signal|Computed)(?:\(|$)/.test(root.type ?? "")) {
      add(root.name, "Value", root.name, root.type);
      continue;
    }
    if (root.name === "index") {
      add(root.name, "Value", root.name, root.type);
      continue;
    }
    for (const member of (root.type && types.get(root.type)) || []) {
      if (member.kind !== "property" || !/^[a-z][A-Za-z0-9_]*$/.test(member.name)) continue;
      if (/^(on|bind|link|get|is)[A-Z]/.test(member.name)) continue;
      add(root.name, member.name, `${root.name}.${member.name}`, member.type);
    }
  }
  return out;
}

/** A lexical parameter avoids textual substitution (including inside strings). */
export function transformedBinding(source: BindingSource, transform: string): string {
  return transform.trim()
    ? `Fn.new {|value| ${transform.trim()} }.call(${source.valueExpression})`
    : source.expression;
}

/** Only our exact generated form round-trips into the picker. Arbitrary
 *  expressions stay untouched in Custom expression mode. */
export function selectedBinding(
  formula: string,
  sources: readonly BindingSource[],
): {
  source: BindingSource;
  transform: string;
} | null {
  const text = formula.trim();
  const direct = sources.find((s) => s.expression === text);
  if (direct) return { source: direct, transform: "" };
  const match = /^Fn\.new \{\|value\| ([\s\S]*) \}\.call\(([^()]*)\)$/.exec(text);
  if (!match) return null;
  const transform = match[1];
  const valueExpression = match[2];
  if (transform === undefined || valueExpression === undefined) return null;
  const source = sources.find((s) => s.valueExpression === valueExpression);
  if (!source || transformedBinding(source, transform) !== text) return null;
  return { source, transform };
}
