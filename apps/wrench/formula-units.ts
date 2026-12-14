// Formula units (F16 § 11.1): every Properties formula — a control's bound
// row or a command's, a tray Computed's Formula, a tray Signal's Value — is a unit of the
// language service, `scratch` (it sees the program; the program does not
// see it) and `formula` (indexed for references and rename, listed in
// Problems). Its id names the form, the object and the row, so the view can
// put a diagnostic or a reference back on the row it came from.

import { specFormulas, specsOf } from "../../sdk/wren/runtime/spec-model.ts";
import type { SourceUnit } from "../../sdk/wren/language/types.ts";
import type { ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";
import type { ControlSpec, WindowDoc } from "../../sdk/wren/runtime/form-model.ts";
import { isTrayFieldKey, trayKind, trayRowValue } from "../../sdk/wren/runtime/tray-model.ts";

export const FORMULA_PREFIX = "formula:";

export interface FormulaUnitRef {
  readonly formId: string;
  /** A control's id (with `key`) or a tray item's id. */
  readonly objectId: string;
  /** The bound row of a control; `formula` or `value` for a tray item. */
  readonly key: string;
}

export function formulaUnitId(ref: FormulaUnitRef): string {
  return `${FORMULA_PREFIX}${ref.formId}/${ref.objectId}/${ref.key}`;
}

export function parseFormulaUnit(id: string): FormulaUnitRef | null {
  if (!id.startsWith(FORMULA_PREFIX)) return null;
  const [formId, objectId, key] = id.slice(FORMULA_PREFIX.length).split("/");
  if (!formId || !objectId || !key) return null;
  return { formId, objectId, key };
}

/** The label a hover says a formula is declared in: `Form1 ▸ status.Text`. */
function unitLabel(form: WindowDoc, object: ControlSpec, key: string): string {
  // A tray item's own value or formula is the item itself; any other key is
  // one of its rows.
  const row = isTrayFieldKey(key) ? "" : `.${key.charAt(0).toUpperCase()}${key.slice(1)}`;
  return `${form.form.name} ▸ ${object.name}${row}`;
}

/** Every formula of one form as units. */
export function formFormulaUnits(
  formId: string,
  doc: WindowDoc,
): Array<SourceUnit & { label: string }> {
  const out: Array<SourceUnit & { label: string }> = [];
  for (const c of doc.controls) {
    for (const [key, bind] of Object.entries(c.binds ?? {}))
      out.push({
        id: formulaUnitId({ formId, objectId: c.id, key }),
        source: bind.formula,
        label: unitLabel(doc, c, key),
        scratch: true,
        formula: true,
      });
    // The formulas a structured design property holds (`@wren-formula`: a
    // table's column cells), one unit each.
    for (const spec of specsOf(c.type)) {
      const value = c.specs?.[spec.key];
      if (value === undefined) continue;
      for (const f of specFormulas(spec, value))
        if (f.text.trim())
          out.push({
            id: formulaUnitId({ formId, objectId: c.id, key: f.key }),
            source: f.text,
            label: `${doc.form.name} ▸ ${c.name}.${f.entry} ${f.formula.field}`,
            scratch: true,
            formula: true,
          });
    }
  }
  for (const c of doc.commands)
    for (const [key, bind] of Object.entries(c.binds ?? {}))
      out.push({
        id: formulaUnitId({ formId, objectId: c.id, key }),
        source: bind.formula,
        label: `${doc.form.name} ▸ ${c.name}.${key.charAt(0).toUpperCase()}${key.slice(1)}`,
        scratch: true,
        formula: true,
      });
  // A tray item's formula rows (a Computed's Formula) and its expression
  // rows when written (a Signal's Value), by their kind's declared roles.
  for (const t of doc.tray ?? [])
    for (const row of trayKind(t.kind)?.rows ?? []) {
      if (row.role !== "formula" && row.role !== "expression") continue;
      const text = String(trayRowValue(t, row.key) ?? "");
      if (row.role === "expression" && !text) continue;
      out.push({
        id: formulaUnitId({ formId, objectId: t.id, key: row.key }),
        source: text,
        label: `${doc.form.name} ▸ ${t.name}`,
        scratch: true,
        formula: true,
      });
    }
  return out;
}

/** Every formula of the project as units. */
export function formulaUnits(project: ProjectDoc): SourceUnit[] {
  return [...project.forms, ...project.userControls].flatMap((f) => formFormulaUnits(f.id, f.doc));
}

/** The form a formula unit belongs to, or null for any other unit. */
export function formulaForm(
  project: ProjectDoc,
  unit: string,
): { id: string; doc: WindowDoc } | null {
  const ref = parseFormulaUnit(unit);
  if (!ref) return null;
  return [...project.forms, ...project.userControls].find((f) => f.id === ref.formId) ?? null;
}

// ── Static cycles (§ 2.4, § 11.3) ────────────────────────────────────────
// Nodes are a form's bindings (`control.key`) and its tray items; an edge
// goes from a formula to each form member it names at a chain head (a tray
// item, or a control — whose bound rows it then depends on), and from a
// two-way row's cell to the row. Tarjan finds the strongly connected
// components; each member of a cycle gets the path.

const NAME_RE = /[A-Za-z_][A-Za-z0-9_]*/g;

/** The identifiers a formula names at a chain head (not after a `.`). */
export function headNames(formula: string): string[] {
  const out: string[] = [];
  // Strings are skipped (an interpolation's `%(…)` is inside one — read it).
  const text = formula.replace(/"(?:[^"\\]|\\.)*"/g, (s) => {
    const inner = [...s.matchAll(/%\(([^)]*)\)/g)].map((m) => m[1]).join(" ");
    return " ".repeat(Math.max(0, s.length - inner.length - 1)) + inner + " ";
  });
  let last = -1;
  for (const m of text.matchAll(NAME_RE)) {
    const before = text.slice(last + 1, m.index).trimEnd();
    if (!before.endsWith(".")) out.push(m[0]);
    last = m.index + m[0].length - 1;
  }
  return out;
}

export interface BindingCycle {
  /** The units on the cycle, in order. */
  readonly units: readonly string[];
  /** The names, for the message: `left → total → left`. */
  readonly path: string;
}

/** The static cycles among one form's formulas. */
export function bindingCycles(formId: string, doc: WindowDoc): BindingCycle[] {
  interface Node {
    readonly id: string;
    readonly name: string;
    readonly unit: string | null;
    readonly names: readonly string[];
  }
  const nodes = new Map<string, Node>();
  const byName = new Map<string, string[]>();
  const add = (node: Node) => {
    nodes.set(node.id, node);
    byName.set(node.name, [...(byName.get(node.name) ?? []), node.id]);
  };
  for (const t of doc.tray ?? []) {
    const row = trayKind(t.kind)?.rows.find((r) => r.role === "formula" || r.role === "expression");
    const text = row ? String(trayRowValue(t, row.key) ?? "") : "";
    add({
      id: t.id,
      name: t.name,
      unit: row && text ? formulaUnitId({ formId, objectId: t.id, key: row.key }) : null,
      // An expression row (a Signal's Value) runs once: it does not depend
      // on anything live.
      names: row?.role === "formula" ? headNames(text) : [],
    });
  }
  for (const c of doc.controls)
    for (const [key, bind] of Object.entries(c.binds ?? {})) {
      const id = `${c.id}.${key}`;
      add({
        id,
        name: c.name,
        unit: formulaUnitId({ formId, objectId: c.id, key }),
        names: headNames(bind.formula),
      });
      // A two-way row writes the cell its chain lands on (`store.selection`,
      // `item.done`), never the object the chain starts from, and nothing a
      // formula reads can be written by a row except that cell — so the
      // write-back adds no edge. (Modelled as head → row it made every
      // Repeater whose Selected links into the Store its Items read a cycle.)
    }
  const edges = (id: string): string[] =>
    (nodes.get(id)?.names ?? []).flatMap((name) => byName.get(name) ?? []).filter((x) => x !== id);
  // Tarjan.
  let index = 0;
  interface Visit {
    readonly node: Node;
    readonly at: number;
    low: number;
  }
  const visits = new Map<string, Visit>();
  const stack: Visit[] = [];
  const on = new Set<string>();
  const cycles: BindingCycle[] = [];
  const visit = (v: string): Visit => {
    const node = nodes.get(v);
    if (!node) throw new Error(`Binding graph refers to missing node ${v}`);
    const current: Visit = { node, at: index, low: index };
    visits.set(v, current);
    index++;
    stack.push(current);
    on.add(v);
    for (const w of edges(v)) {
      const seen = visits.get(w);
      if (!seen) {
        const child = visit(w);
        current.low = Math.min(current.low, child.low);
      } else if (on.has(w)) current.low = Math.min(current.low, seen.at);
    }
    if (current.low === current.at) {
      const component: Node[] = [];
      let popped: Visit;
      do {
        const top = stack.pop();
        if (!top) throw new Error("Binding graph cycle stack ended before its root");
        popped = top;
        on.delete(popped.node.id);
        component.push(popped.node);
      } while (popped !== current);
      const self = component.length === 1 && edges(v).includes(v);
      if (component.length > 1 || self) {
        const ordered = component.reverse();
        const names = ordered.map((node) => node.name);
        cycles.push({
          units: ordered.map((node) => node.unit).filter((u): u is string => u !== null),
          path: [...names, names[0]].join(" → "),
        });
      }
    }
    return current;
  };
  for (const id of nodes.keys()) if (!visits.has(id)) visit(id);
  return cycles;
}
