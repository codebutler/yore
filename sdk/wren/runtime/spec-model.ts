// Structured design properties (`@wren-spec`): a control's specs are plain
// JSON values a designer stores under `specs:` by key (a table's columns),
// validated by the schema its widget's metadata declares, handed whole to
// the spec's method at run time, and edited with the designer editor its
// `@wren-editor` names. Their `@wren-formula` fields are Wren formulas a
// list's rows evaluate per item (`@wren-rows`). Pure and a leaf (the
// prelude, the form model and Wrench import it): which control types have
// specs is the generated designer metadata's answer, never a type name.

import {
  designJsonProblem,
  type DesignFormula,
  type DesignJson,
  type DesignSpec,
  type DesignerControl,
} from "../bindings/designer.ts";
import { DESIGNER_CONTROLS } from "../generated/designer/index.ts";
import { wrenLiteral } from "./wren-literal.ts";
import { defined } from "../invariants.ts";

export type { DesignJson, DesignSpec } from "../bindings/designer.ts";

/** A control type's designer metadata (null: none — a UserControl). */
export type DesignLookup = (type: string) => DesignerControl | null;

const DESIGNS = new Map(DESIGNER_CONTROLS.map((d) => [d.widget, d] as const));

/** The generated metadata of the toolkit's controls. */
export const builtinDesign: DesignLookup = (type) => DESIGNS.get(type) ?? null;

/** A control's stored specs, by key. */
export type ControlSpecs = Readonly<Record<string, DesignJson>>;

/** The specs a control type declares (none for most). */
export function specsOf(type: string, lookup: DesignLookup = builtinDesign): readonly DesignSpec[] {
  return lookup(type)?.specs ?? [];
}

/** The spec of a type under a key, or null. */
export function specOf(
  type: string,
  key: string,
  lookup: DesignLookup = builtinDesign,
): DesignSpec | null {
  return specsOf(type, lookup).find((s) => s.key === key) ?? null;
}

/** A new control's specs: each one's declared default (absent: none). */
export function defaultSpecs(
  type: string,
  lookup: DesignLookup = builtinDesign,
): ControlSpecs | undefined {
  const specs = specsOf(type, lookup);
  return specs.length ? Object.fromEntries(specs.map((s) => [s.key, s.default])) : undefined;
}

/** A stored `specs:` map, checked against the type's schemas: a key the type
 *  does not declare, or a value that does not fit, is an error naming it; a
 *  declared spec the file leaves out is its default. */
export function parseSpecs(
  type: string,
  raw: unknown,
  at: string,
  lookup: DesignLookup = builtinDesign,
): ControlSpecs | undefined {
  const specs = specsOf(type, lookup);
  if (raw === undefined) return defaultSpecs(type, lookup);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new Error(`${at} must be a map.`);
  const out: Record<string, DesignJson> = {};
  for (const key of Object.keys(raw))
    if (!specs.some((s) => s.key === key))
      throw new Error(`${at}.${key}: ${type} has no spec ${key}.`);
  for (const spec of specs) {
    const value = (raw as Record<string, unknown>)[spec.key];
    if (value === undefined) {
      out[spec.key] = spec.default;
      continue;
    }
    const problem = designJsonProblem(spec.schema, value, `${at}.${spec.key}`);
    if (problem) throw new Error(problem);
    out[spec.key] = value as DesignJson;
  }
  return specs.length ? out : undefined;
}

// ── Formulas ────────────────────────────────────────────────────────────────

/** A spec's formula as a designer lists it: its unit key, its text, which
 *  entry it belongs to and the formula field it is. */
export interface SpecFormula {
  /** `spec:<spec key>:<entry>:<field>` (a formula unit's key). */
  readonly key: string;
  readonly spec: string;
  /** The entry's id (its `id` field, else its place), "" for the spec's own record. */
  readonly entry: string;
  readonly formula: DesignFormula;
  readonly text: string;
}

type JsonRecord = { readonly [key: string]: DesignJson };

const isRecord = (v: DesignJson | undefined): v is JsonRecord =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The records a formula's path leads to, each with its entry id. */
function entriesAt(
  value: DesignJson,
  path: readonly string[],
): { id: string; record: JsonRecord }[] {
  if (!path.length) return isRecord(value) ? [{ id: "", record: value }] : [];
  if (!isRecord(value)) return [];
  const next = value[defined(path[0], "required path[0]")];
  const rest = path.slice(1);
  if (!Array.isArray(next)) return entriesAt(next ?? null, rest);
  return (next as readonly DesignJson[]).flatMap((item, i) => {
    const id = isRecord(item) && typeof item.id === "string" ? item.id : String(i);
    return entriesAt(item, rest).map((e) => ({
      id: e.id ? `${id}.${e.id}` : id,
      record: e.record,
    }));
  });
}

/** Every formula of a stored spec value, in entry order. */
export function specFormulas(spec: DesignSpec, value: DesignJson): SpecFormula[] {
  const out: SpecFormula[] = [];
  for (const formula of spec.formulas)
    for (const { id, record } of entriesAt(value, formula.path)) {
      const text = record[formula.field];
      out.push({
        key: `spec:${spec.key}:${id}:${formula.field}`,
        spec: spec.key,
        entry: id,
        formula,
        text: typeof text === "string" ? text : "",
      });
    }
  return out;
}

/** A spec formula unit key's parts, or null for any other key. */
export function parseSpecFormulaKey(
  key: string,
): { readonly spec: string; readonly entry: string; readonly field: string } | null {
  const m = /^spec:([^:]+):([^:]*):([^:]+)$/.exec(key);
  return m
    ? {
        spec: defined(m[1], "required m[1]"),
        entry: defined(m[2], "required m[2]"),
        field: defined(m[3], "required m[3]"),
      }
    : null;
}

/** The text of one formula of a control's specs (null: no such formula). */
export function specFormulaText(
  type: string,
  specs: ControlSpecs | undefined,
  key: string,
  lookup: DesignLookup = builtinDesign,
): string | null {
  const parts = parseSpecFormulaKey(key);
  const spec = parts ? specOf(type, parts.spec, lookup) : null;
  if (!parts || !spec || !specs || specs[spec.key] === undefined) return null;
  return (
    specFormulas(spec, defined(specs[spec.key], "required specs[spec.key]")).find(
      (f) => f.key === key,
    )?.text ?? null
  );
}

/** A spec value with one formula's text replaced (unchanged when the key
 *  names no formula of it). */
export function withSpecFormula(
  spec: DesignSpec,
  value: DesignJson,
  key: string,
  text: string,
): DesignJson {
  const parts = parseSpecFormulaKey(key);
  const formula = spec.formulas.find((f) => f.field === parts?.field);
  if (!parts || parts.spec !== spec.key || !formula) return value;
  const ids = parts.entry ? parts.entry.split(".") : [];
  const walk = (at: DesignJson, path: readonly string[], rest: readonly string[]): DesignJson => {
    if (!isRecord(at)) return at;
    if (!path.length) return rest.length ? at : { ...at, [formula.field]: text };
    const next = at[defined(path[0], "required path[0]")];
    if (!Array.isArray(next))
      return {
        ...at,
        [defined(path[0], "required path[0]")]: walk(next ?? null, path.slice(1), rest),
      };
    const list = next as readonly DesignJson[];
    return {
      ...at,
      [defined(path[0], "required path[0]")]: list.map((item, i) => {
        const id = isRecord(item) && typeof item.id === "string" ? item.id : String(i);
        return id === rest[0] ? walk(item, path.slice(1), rest.slice(1)) : item;
      }),
    };
  };
  return walk(value, formula.path, ids);
}

// ── Row values ──────────────────────────────────────────────────────────────

/** The entries of a control's specs whose cells are designed templates
 *  (`@wren-cells`: a table's template columns), as `<spec>:<entry id>`. A
 *  formula of such an entry fills nothing: the template does. */
function templateEntries(
  design: DesignerControl | null,
  specs: ControlSpecs | undefined,
): Set<string> {
  const out = new Set<string>();
  for (const slot of design?.slots ?? []) {
    const via = slot.via;
    if (via.kind !== "cells") continue;
    const value = specs?.[via.spec];
    if (value === undefined) continue;
    for (const { id, record } of entriesAt(value, via.path))
      if (record[via.field] === true) out.add(`${via.spec}:${id}`);
  }
  return out;
}

/** Whether a control's rows come from its Items now, as a spec's
 *  `@wren-rows-from` field says (a table's Source); null when no spec of its
 *  says (its Items, when bound, decide). */
export function rowsFromItems(
  design: DesignerControl,
  specs: ControlSpecs | undefined,
): boolean | null {
  for (const spec of design.specs ?? []) {
    if (!spec.rowsFrom) continue;
    const value = specs?.[spec.key];
    const field =
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as { readonly [key: string]: DesignJson })[spec.rowsFrom.field]
        : undefined;
    return field === spec.rowsFrom.value;
  }
  return null;
}

/** The block (`{|item, index| … }`) that makes one row value from an item,
 *  from the formula fields of a control's specs that name a target: each
 *  target is a list of the formulas' results in entry order, an empty
 *  formula falling back to its `or` field's, else "". Each result shows as
 *  a value the row takes (`WrenchBind_.value_`). Null when no formula names
 *  a target. */
export function rowValueSource(
  type: string,
  specs: ControlSpecs | undefined,
  indent: string,
  lookup: DesignLookup = builtinDesign,
): string | null {
  const targets = new Map<string, string[]>();
  const templates = templateEntries(lookup(type), specs);
  for (const spec of specsOf(type, lookup)) {
    const value = specs?.[spec.key];
    if (value === undefined) continue;
    const all = specFormulas(spec, value);
    for (const f of all) {
      const target = f.formula.target;
      if (target === undefined) continue;
      // A template column's cell is the widget its template builds: its
      // place in the row holds nothing (the place still counts).
      if (templates.has(`${f.spec}:${f.entry}`) && f.formula.or === undefined) {
        const list = targets.get(target) ?? [];
        list.push(wrenLiteral(""));
        targets.set(target, list);
        continue;
      }
      let text = f.text.trim();
      // A formula left empty falls back to another (`or=`: a sort key to its
      // cell's). That one may give a widget its own field takes (a cell);
      // here it gives its text, never the widget (WrenchBind_.plain_).
      let fallback = false;
      if (!text && f.formula.or !== undefined) {
        text =
          all.find((o) => o.entry === f.entry && o.formula.field === f.formula.or)?.text.trim() ??
          "";
        fallback = text !== "";
      }
      const list = targets.get(target) ?? [];
      list.push(text ? `WrenchBind_.${fallback ? "plain_" : "value_"}(${text})` : wrenLiteral(""));
      targets.set(target, list);
    }
  }
  if (!targets.size) return null;
  const fields = [...targets].map(
    ([target, values]) => `${wrenLiteral(target)}: [${values.join(", ")}]`,
  );
  return `{|item, index|\n${indent}  return {${fields.join(", ")}}\n${indent}}`;
}

/** The rows a designer sketches in a control whose rows are values
 *  (`@wren-rows`), so its layout is judged with rows in it: `count` rows,
 *  each target holding its formulas' text ("= item.name") or "…" for an
 *  empty one, the copies after the first dimmed through the row's `dim`
 *  field when it declares one. Null when its rows do not come from Items:
 *  its spec's `@wren-rows-from` field says so, or (with none) no Items is
 *  bound and no formula written; its specs' own rows show instead. */
export function sketchRows(
  design: DesignerControl,
  specs: ControlSpecs | undefined,
  itemsBound: boolean,
  count = 3,
): Record<string, DesignJson>[] | null {
  if (!design.rowValues) return null;
  const targets = new Map<string, string[]>();
  const templates = templateEntries(design, specs);
  let written = false;
  for (const spec of design.specs ?? []) {
    const value = specs?.[spec.key];
    if (value === undefined) continue;
    for (const f of specFormulas(spec, value)) {
      if (f.formula.target === undefined || f.formula.or !== undefined) continue;
      // A template column's cell shows its template (the designer puts it in).
      if (templates.has(`${f.spec}:${f.entry}`)) {
        written = true;
        const list = targets.get(f.formula.target) ?? [];
        list.push("");
        targets.set(f.formula.target, list);
        continue;
      }
      const text = f.text.trim();
      if (text) written = true;
      const list = targets.get(f.formula.target) ?? [];
      list.push(text ? `= ${text}` : "…");
      targets.set(f.formula.target, list);
    }
  }
  // A spec that says where the rows come from decides: from Items, the
  // sketch shows (blank cells where nothing is written yet); from the spec,
  // its own rows show. Else Items bound or a formula written decides.
  const from = rowsFromItems(design, specs);
  if (from === false || (from === null && !itemsBound && !written)) return null;
  if (!targets.size) return null;
  const dim = design.rowValues.dim;
  return Array.from({ length: count }, (_, i) => ({
    id: `sketch${String(i + 1)}`,
    ...Object.fromEntries(targets),
    // The first row is the sketch; the rest are its faded copies.
    ...(dim !== undefined && i > 0 ? { [dim]: true } : {}),
  }));
}
