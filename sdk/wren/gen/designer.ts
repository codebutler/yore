import { valueText } from "../value-text.ts";
import { defined } from "../invariants.ts";
// A designer's metadata for each `@wren-control` widget (plan
// 2026-09-25-wrench-g1.md § G1.3c, bindings plan § 5.5): its Toolbox facts
// from the class tags, one Properties row per `@wren-design` property (its
// kind from the type, refined by the tag's text), one Events row per
// `@wren-design` event, and each row's default — read by the PROBE, which
// builds the widget headlessly the way a designer would and reads every
// row back. Written to `sdk/wren/generated/designer/<Widget>.ts`.

import { iconAsset } from "../../platform/renderer/icon-assets.ts";
import { GENERATED_DIR, type GeneratedFiles } from "./emit-ts.ts";
import type { ClassIR, ProgramIR, PropIR, TypeIR } from "./ir.ts";
import {
  designJsonProblem,
  type DesignFormula,
  type DesignJson,
  type DesignRow,
  type DesignRowKind,
  type DesignRowValues,
  type DesignSchema,
  type DesignSpec,
  type DesignValue,
  type DesignerControl,
  type DesignTemplate,
} from "../bindings/designer.ts";

type Row = Omit<DesignRow, "default" | "derived"> & { readonly defaultTag?: string };

/** The `@wren-default` word that marks a derived row (see `DesignRow.derived`). */
export const DERIVED_DEFAULT = "auto";

const title = (name: string) => defined(name[0], "required name[0]").toUpperCase() + name.slice(1);
const words = (value: string) =>
  title(value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_]/g, " "));

/** `key=value` pairs of a tag's text (`icon=wrench-button size=100x30`). */
function pairs(text: string, where: string, problems: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of text.split(/\s+/).filter(Boolean)) {
    const at = part.indexOf("=");
    if (at <= 0) {
      problems.push(`${where}: "${part}" is not key=value.`);
      continue;
    }
    out.set(part.slice(0, at), part.slice(at + 1));
  }
  return out;
}

function size(value: string | undefined, fallback: { width: number; height: number }) {
  const m = value ? /^(\d+)x(\d+)$/.exec(value) : null;
  return m ? { width: Number(m[1]), height: Number(m[2]) } : fallback;
}

/** A row's kind from its type (before the tag's `row=` refines it). */
function kindOf(type: TypeIR): DesignRowKind | null {
  switch (type.k) {
    case "string":
    case "text":
      return "text";
    case "path":
      return "path";
    case "int":
    case "num":
      return "number";
    case "bool":
      return "boolean";
    case "enum":
      return "enum";
    case "value":
      return type.cls === "Color"
        ? "color"
        : type.cls === "Font"
          ? "font"
          : type.cls === "Insets"
            ? "insets"
            : null;
    case "list":
      return type.of.k === "string" ? "list" : null;
    case "oneOf":
      if (type.of.some((t) => t.k === "value" && t.cls === "Font")) return "font";
      if (type.of.some((t) => t.k === "value" && t.cls === "Insets")) return "insets";
      if (type.of.some((t) => t.k === "num" || t.k === "int")) return "number";
      // Text that may also be styled runs (`Widget.text`): the row edits the plain text.
      if (type.of.some((t) => t.k === "string" || t.k === "text")) return "text";
      return null;
    default:
      return null;
  }
}

/** A list option of a control's tag (`omit=font,KeyDown`, `rows=text,gap`). */
function listOption(c: ClassIR, name: string): Set<string> {
  const m = new RegExp(`(?:^|\\s)${name}=(\\S+)`).exec(c.control?.spec ?? "");
  return new Set(m ? defined(m[1], "required m[1]").split(",") : []);
}

/** The inherited rows and events a control leaves out (`omit=font,KeyDown`). */
const omitted = (c: ClassIR) => listOption(c, "omit");

/** Every class a control inherits design members from, nearest first. */
function lineage(c: ClassIR, classes: ReadonlyMap<string, ClassIR>): ClassIR[] {
  const chain: ClassIR[] = [];
  for (let at: ClassIR | undefined = c; at; at = at.extends ? classes.get(at.extends) : undefined)
    chain.push(at);
  return chain;
}

/** `@wren-template`, from the class and its ancestors (each field from the
 *  nearest that gives it): the generated members a designer's row template
 *  drives (the shape rule's `items` and `selectedItem`), the default row's
 *  member, and the rows saying the list runs across and may be picked. */
function templateOf(
  c: ClassIR,
  classes: ReadonlyMap<string, ClassIR>,
): { template?: DesignTemplate } {
  const declared = lineage(c, classes).flatMap((k) => (k.template ? [k.template] : []));
  if (!declared.length) return {};
  const field = <K extends "default" | "across" | "picks" | "fills">(key: K) =>
    declared.find((t) => t[key] !== undefined)?.[key];
  const dflt = field("default"),
    across = field("across"),
    picks = field("picks"),
    fills = field("fills");
  return {
    template: {
      items: "items",
      selected: "selectedItem",
      ...(dflt !== undefined ? { default: dflt } : {}),
      ...(across !== undefined ? { across } : {}),
      ...(picks !== undefined ? { picks } : {}),
      ...(fills !== undefined ? { fills } : {}),
    },
  };
}

/** A spec's schema from the TypeScript type its method takes; null (with a
 *  problem) for a type a stored design value cannot hold. */
function schemaOf(type: TypeIR, where: string, problems: string[]): DesignSchema | null {
  switch (type.k) {
    case "string":
    case "text":
    case "path":
      return type.literals?.every((l) => typeof l === "string")
        ? { k: "enum", options: type.literals as string[] }
        : { k: "string" };
    case "int":
    case "num":
      return { k: "number" };
    case "bool":
      return { k: "boolean" };
    case "enum":
      return { k: "enum", options: type.options };
    case "list":
    case "map": {
      const of = schemaOf(type.of, where, problems);
      return of ? { k: type.k, of } : null;
    }
    case "oneOf": {
      const of = type.of.map((t) => schemaOf(t, where, problems));
      return of.every((t) => t !== null) ? { k: "oneOf", of } : null;
    }
    case "record": {
      const fields: { name: string; schema: DesignSchema; optional?: true }[] = [];
      for (const f of type.fields) {
        const schema = schemaOf(f.type, `${where}.${f.name}`, problems);
        if (!schema) return null;
        fields.push({ name: f.name, schema, ...(f.type.optional ? { optional: true } : {}) });
      }
      return { k: "record", fields };
    }
    default:
      problems.push(`${where}: a @wren-spec holds plain data (text, numbers, lists, records).`);
      return null;
  }
}

/** The `@wren-formula` fields of a spec's record, and the path down to
 *  each (through lists of records). */
function formulasOf(type: TypeIR, path: readonly string[]): DesignFormula[] {
  if (type.k === "list") return formulasOf(type.of, path);
  if (type.k !== "record") return [];
  return type.fields.flatMap((f) =>
    f.formula
      ? [
          {
            path,
            field: f.name,
            ...(f.formula.target !== undefined ? { target: f.formula.target } : {}),
            ...(f.formula.or !== undefined ? { or: f.formula.or } : {}),
          },
        ]
      : formulasOf(f.type, [...path, f.name]),
  );
}

/** The `@wren-cell-template` field of a spec's record: the path to the
 *  list of records it is in (each entry has an `id`), and its name. */
function cellTemplateOf(
  type: TypeIR,
  path: readonly string[],
): { readonly path: readonly string[]; readonly field: string }[] {
  if (type.k === "list") return cellTemplateOf(type.of, path);
  if (type.k !== "record") return [];
  return type.fields.flatMap((f) =>
    f.cellTemplate ? [{ path, field: f.name }] : cellTemplateOf(f.type, [...path, f.name]),
  );
}

/** `@wren-cells` (the class's or an ancestor's): one slot per template
 *  column, from the one `@wren-cell-template` field of its specs. */
function cellSlotsOf(
  c: ClassIR,
  classes: ReadonlyMap<string, ClassIR>,
  problems: string[],
): DesignerControl["slots"] {
  const chain = lineage(c, classes);
  if (!chain.some((k) => k.cells)) return [];
  const where = `${c.file}: ${c.name} @wren-cells`;
  const found: { spec: string; path: readonly string[]; field: string }[] = [];
  for (const k of chain)
    for (const spec of k.specs ?? []) {
      const param = k.methods.find((m) => m.name === spec.member)?.params[0]?.type;
      if (param?.k !== "record") continue;
      for (const t of cellTemplateOf(param, []))
        if (!found.some((f) => f.spec === spec.key)) found.push({ spec: spec.key, ...t });
    }
  const at = found[0];
  if (found.length !== 1 || !at || !at.path.length) {
    problems.push(
      `${where}: give exactly one @wren-spec a @wren-cell-template boolean field in a list of records with an id (its template columns).`,
    );
    return [];
  }
  return [
    {
      name: "",
      label: "Cell",
      via: {
        kind: "cells",
        member: "cells",
        needed: "onCellNeeded",
        released: "onCellReleased",
        spec: at.spec,
        path: at.path,
        field: at.field,
      },
    },
  ];
}

/** `@wren-rows`, from the class or the nearest ancestor that declares it. */
function rowValuesOf(c: ClassIR, classes: ReadonlyMap<string, ClassIR>): DesignRowValues | null {
  const declared = lineage(c, classes).find((k) => k.rowsSetter);
  if (!declared?.rowsSetter) return null;
  return {
    items: "items",
    selected: "selectedItem",
    setter: declared.rowsSetter,
    ...(declared.rowsDim !== undefined ? { dim: declared.rowsDim } : {}),
  };
}

/** The `@wren-spec`s of a class and its ancestors (the nearest declaring
 *  each key): each one's schema from its method's record parameter, its
 *  JSON default, and its formula fields, whose targets must be list fields
 *  of the `@wren-rows` setter's row. */
function specsOf(
  c: ClassIR,
  classes: ReadonlyMap<string, ClassIR>,
  problems: string[],
): DesignSpec[] {
  const chain = lineage(c, classes);
  const rows = rowValuesOf(c, classes);
  const rowType = rows
    ? chain.flatMap((k) => k.methods).find((m) => m.name === rows.setter)?.params[0]?.type
    : undefined;
  const rowRecord = rowType?.k === "list" && rowType.of.k === "record" ? rowType.of : null;
  const out: DesignSpec[] = [];
  for (const k of chain)
    for (const spec of k.specs ?? []) {
      if (out.some((s) => s.key === spec.key)) continue;
      const where = `${k.file}: ${k.name}.${spec.member} @wren-spec ${spec.key}`;
      const method = k.methods.find((m) => m.name === spec.member);
      const param =
        method?.params.length === 1
          ? defined(method.params[0], "required method.params[0]").type
          : undefined;
      if (!method?.fluent || param?.k !== "record") {
        problems.push(`${where}: a spec is taken whole by a fluent method of one record.`);
        continue;
      }
      const schema = schemaOf(param, where, problems);
      if (!schema) continue;
      let dflt: DesignJson = null;
      try {
        dflt = JSON.parse(spec.default ?? "null") as DesignJson;
      } catch {
        problems.push(`${where}: its @wren-default is not JSON.`);
        continue;
      }
      const wrong = designJsonProblem(schema, dflt, "its @wren-default");
      if (wrong) {
        problems.push(`${where}: ${wrong}`);
        continue;
      }
      const formulas = formulasOf(param, []);
      for (const f of formulas) {
        const at = `${where}: @wren-formula on ${[...f.path, f.field].join(".")}`;
        if (f.target !== undefined) {
          const target = rowRecord?.fields.find((x) => x.name === f.target);
          if (!rowRecord)
            problems.push(`${at}: a target needs @wren-rows on the class (the rows it fills).`);
          else if (target?.type.k !== "list")
            problems.push(
              `${at}: ${f.target} is no list field of the row ${defined(rows, "required rows").setter} takes.`,
            );
        }
        if (
          f.or !== undefined &&
          !formulas.some((o) => o.field === f.or && o.path.join(".") === f.path.join("."))
        )
          problems.push(`${at}: or=${f.or} names no formula field beside it.`);
      }
      // `@wren-rows-from`: a top-level enum field one of whose values says
      // the rows come from Items.
      const marked = param.fields.filter((f) => f.rowsFrom !== undefined);
      const from = marked[0];
      if (marked.length > 1) problems.push(`${where}: @wren-rows-from is on more than one field.`);
      else if (from && !rows)
        problems.push(`${where}: @wren-rows-from on ${from.name} needs @wren-rows on the class.`);
      else if (
        from &&
        !(
          (from.type.k === "enum" &&
            from.type.options.includes(defined(from.rowsFrom, "required from.rowsFrom"))) ||
          ((from.type.k === "string" || from.type.k === "text") &&
            from.type.literals?.includes(defined(from.rowsFrom, "required from.rowsFrom")))
        )
      )
        problems.push(
          `${where}: @wren-rows-from ${String(from.rowsFrom)} on ${from.name}: the field never holds that value.`,
        );
      out.push({
        key: spec.key,
        label: words(spec.key),
        member: spec.member,
        ...(spec.editor !== undefined ? { editor: spec.editor } : {}),
        schema,
        default: dflt,
        formulas,
        ...(from && rows && marked.length === 1
          ? {
              rowsFrom: {
                field: from.name,
                value: defined(from.rowsFrom, "required from.rowsFrom"),
              },
            }
          : {}),
      });
    }
  return out;
}

/** What a control class declares for the designer beyond its rows: the
 *  member that names its set of exclusive options, the calls it gets in a
 *  fixed box, the reader that says whether it shows itself and the
 *  picture it shows (its own declaration, or the nearest ancestor's); whether it is the plain
 *  container and its Toolbox place (its own only). Written only when
 *  declared. */
export function designerFacts(
  c: ClassIR,
  classes: ReadonlyMap<string, ClassIR>,
  problems: string[] = [],
): Pick<
  DesignerControl,
  | "exclusiveGroup"
  | "placed"
  | "designOutline"
  | "role"
  | "order"
  | "paintSurface"
  | "rowValues"
  | "specs"
> {
  const chain = lineage(c, classes);
  // `@wren-control order=<n>`: this class's own place in a Toolbox.
  const given = c.control
    ? pairs(c.control.spec, `${c.file}: ${c.name} @wren-control`, problems).get("order")
    : undefined;
  const order = given !== undefined && /^\d+$/.test(given) ? Number(given) : undefined;
  if (given !== undefined && order === undefined)
    problems.push(`${c.file}: ${c.name} @wren-control order=${given} must be a whole number.`);
  const exclusiveGroup = chain.find((k) => k.exclusiveGroup !== undefined)?.exclusiveGroup;
  const placed = chain.find((k) => k.placed !== undefined)?.placed;
  const designOutline = chain.find((k) => k.designOutline !== undefined)?.designOutline;
  const paintSurface = chain.find((k) => k.paintSurface !== undefined)?.paintSurface;
  const rowValues = rowValuesOf(c, classes);
  const specs = specsOf(c, classes, problems);
  return {
    ...(exclusiveGroup !== undefined ? { exclusiveGroup } : {}),
    ...(placed !== undefined ? { placed } : {}),
    ...(designOutline !== undefined ? { designOutline } : {}),
    // The plain container is one class, not its subclasses too.
    ...(c.role !== undefined ? { role: c.role } : {}),
    ...(order !== undefined ? { order } : {}),
    ...(paintSurface !== undefined ? { paintSurface } : {}),
    ...(rowValues ? { rowValues } : {}),
    ...(specs.length ? { specs } : {}),
  };
}

/** What only the whole set of controls can say is wrong: exactly one
 *  control is the plain container (`@wren-role container`), and it takes
 *  placed controls itself (a placed container with no slots). A tree with
 *  no controls at all (a service-only fixture) needs none. */
export function checkDesigners(controls: readonly DesignerControl[]): string[] {
  const problems: string[] = [];
  if (!controls.some((c) => !c.tray)) return problems;
  const containers = controls.filter((c) => c.role === "container");
  if (containers.length !== 1)
    problems.push(
      containers.length
        ? `@wren-role container is on ${containers.map((c) => c.widget).join(", ")}: one control is the plain container.`
        : "No control declares @wren-role container: a designer needs one plain container.",
    );
  const byOrder = new Map<number, string[]>();
  for (const c of controls)
    if (c.order !== undefined) byOrder.set(c.order, [...(byOrder.get(c.order) ?? []), c.widget]);
  for (const [order, widgets] of byOrder)
    if (widgets.length > 1)
      problems.push(
        `@wren-control order=${String(order)} is given to ${widgets.join(", ")}: one place each.`,
      );
  for (const c of containers)
    if (c.container !== "place" || c.slots.length)
      problems.push(
        `${c.file}: ${c.widget} @wren-role container must take placed controls itself (@wren-container, no slots).`,
      );
  return problems;
}

/** A control's Properties rows (alphabetical by label, as the window lists them). */
export function designRows(
  c: ClassIR,
  classes: ReadonlyMap<string, ClassIR>,
  problems: string[],
): Row[] {
  // The nearest class's setter and reader; the nearest class's design tag.
  const sugar = new Map<string, PropIR>();
  const design = new Map<string, NonNullable<PropIR["design"]>>();
  // An override's own words describe the row on this control.
  const described = new Map<string, string>();
  for (const k of lineage(c, classes)) {
    for (const [name, o] of k.designOverrides ?? []) {
      if (!described.has(name) && o.description) described.set(name, o.description);
      if (!design.has(name))
        design.set(name, {
          row: true,
          tag: o.tag,
          ...(o.default !== undefined ? { default: o.default } : {}),
        });
    }
    for (const p of k.props) {
      if (p.sugar && !sugar.has(p.name)) sugar.set(p.name, p);
      if (p.design?.row && !design.has(p.name)) design.set(p.name, p.design);
    }
  }
  // Inherited properties that are rows only on this control (`rows=text`):
  // their own @wren-design/@wren-default still refine them where tagged.
  // `rows=text,textAlign:Alignment,value::multiline`: a label and a row
  // kind after colons, for this control only.
  const labels = new Map<string, string>();
  const kinds = new Map<string, DesignRowKind>();
  for (const entry of listOption(c, "rows")) {
    const [key, label, kind] = entry.split(":");
    if (label) labels.set(defined(key, "required key"), label);
    if (kind) kinds.set(defined(key, "required key"), kind as DesignRowKind);
    if (!design.has(defined(key, "required key"))) {
      const p = [...lineage(c, classes)].flatMap((k) => k.props).find((x) => x.name === key);
      design.set(defined(key, "required key"), {
        row: true,
        tag: p?.design?.tag ?? "",
        ...(p?.design?.default !== undefined ? { default: p.design.default } : {}),
      });
    }
  }
  const rows: Row[] = [];
  const omit = omitted(c);
  for (const [key, tag] of design) {
    if (omit.has(key)) continue;
    const where = `${c.file}: ${c.name}.${key} @wren-design`;
    const p = sugar.get(key);
    if (!p?.sugar) {
      problems.push(`${where}: a designer row needs a fluent setter with a reader.`);
      continue;
    }
    const opts = pairs(tag.tag, where, problems);
    const kind = kinds.get(key) ?? (opts.get("row") as DesignRowKind | undefined) ?? kindOf(p.type);
    if (!kind) {
      problems.push(`${where}: no row for this type; say row=… in the tag.`);
      continue;
    }
    const num = (name: string) => (opts.has(name) ? Number(opts.get(name)) : undefined);
    const labelled = opts.get("options");
    const options =
      kind === "enum"
        ? labelled
          ? labelled.split(",").map((pair) => {
              const pieces = pair.split(":");
              const value = pieces.at(0) ?? "",
                label = pieces.at(1);
              return { value: value, label: (label ?? words(value)).replace(/_/g, " ") };
            })
          : p.type.k === "enum"
            ? p.type.options.map((value) => ({ value, label: words(value) }))
            : []
        : undefined;
    const exclusive = opts.get("exclusive");
    const format = opts.get("format");
    if (format !== undefined && (kind !== "text" || (format !== "icon" && format !== "tracks")))
      problems.push(
        `${where}: format=${format}: a text row's format is icon (a pixel icon's name) or tracks (a grid's shares).`,
      );
    rows.push({
      key,
      label: (labels.get(key) ?? opts.get("label") ?? words(key)).replace(/_/g, " "),
      description: described.get(key) ?? p.description,
      kind,
      ...(options ? { options } : {}),
      ...(num("min") !== undefined ? { min: defined(num("min"), 'num("min") must exist') } : {}),
      ...(num("max") !== undefined ? { max: defined(num("max"), 'num("max") must exist') } : {}),
      ...(num("step") !== undefined
        ? { step: defined(num("step"), 'num("step") must exist') }
        : {}),
      ...(kind === "color" && p.type.optional ? { theme: true } : {}),
      ...(exclusive === "window" || exclusive === "container" ? { exclusive } : {}),
      ...(kind === "text" && (format === "icon" || format === "tracks") ? { format } : {}),
      setter: defined(p.sugar.set, "p.sugar.set must exist"),
      reader: p.sugar.get,
      ...(tag.default !== undefined ? { defaultTag: tag.default } : {}),
    });
  }
  return rows.sort((a, b) => a.label.localeCompare(b.label));
}

/** A value read off a widget, as a `.wrench` file stores it. */
export function storedValue(value: unknown): DesignValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return value;
  if (Array.isArray(value)) return value.map(String).join("\n");
  return valueText(value);
}

/** A `@wren-default` literal: NAME, a number, true/false/null, or text. */
function literal(text: string): DesignValue | { name: true } {
  if (text === "NAME") return { name: true };
  if (text === "true" || text === "false") return text === "true";
  if (text === "null") return null;
  if (text !== "" && Number.isFinite(Number(text))) return Number(text);
  return text.replace(/^"(.*)"$/, "$1");
}

/** Every control's metadata: its rows' defaults read by building the widget. */
export async function probeDesigner(
  program: ProgramIR,
  /** Imports a repo-relative TypeScript file (the build script's). */
  load: (file: string) => Promise<Record<string, unknown>>,
): Promise<{ controls: DesignerControl[]; problems: string[] }> {
  const problems: string[] = [];
  const classes = new Map<string, ClassIR>();
  for (const m of program.modules) for (const c of m.classes) classes.set(c.name, c);
  const controls: DesignerControl[] = [];
  for (const m of program.modules)
    for (const c of m.classes) {
      if (!c.control) continue;
      const where = `${c.file}: ${c.name} @wren-control`;
      const tag = pairs(c.control.spec, where, problems);
      const sizing: { width?: "fixed" | "hug" | "fill"; height?: "fixed" | "hug" | "fill" } = {};
      for (const axis of ["width", "height"] as const) {
        const mode = tag.get(`${axis}Sizing`);
        if (mode === undefined) continue;
        if (mode === "fixed" || mode === "hug" || mode === "fill") sizing[axis] = mode;
        else problems.push(`${where}: ${axis}Sizing=${mode} must be fixed, hug or fill.`);
      }
      const icon = tag.get("icon") ?? `wrench-${c.name.toLowerCase()}`;
      const toolbox = tag.get("toolbox");
      if (toolbox !== undefined && toolbox !== "hidden")
        problems.push(`${where}: toolbox=${toolbox} must be "hidden".`);
      // Every public widget has designer metadata: each names its glyph and
      // size even if it is hidden from the Toolbox.
      if (!iconAsset(icon))
        problems.push(
          `${where}: no Toolbox glyph "${icon}" — give the widget @wren-control icon=<a px- icon> (sdk/platform/renderer/icon-assets.ts).`,
        );
      if (!tag.has("size"))
        problems.push(
          `${where}: no designer size — give the widget @wren-control size=WxH (what a new one is drawn at).`,
        );
      const rows = designRows(c, classes, problems);
      let widget: Record<string, unknown> & { dispose?: () => void };
      try {
        const Widget = (await load(c.file))[c.tsName] as new () => typeof widget;
        widget = new Widget();
      } catch (error) {
        problems.push(`${where}: the probe could not build it: ${String(error)}`);
        continue;
      }
      const withDefaults: DesignRow[] = rows.map(({ defaultTag, ...row }) => {
        // A formula row stores nothing: there is no default to read.
        if (row.kind === "formula") return { ...row, default: null };
        if (defaultTag !== undefined && defaultTag !== DERIVED_DEFAULT)
          return { ...row, default: literal(defaultTag) };
        const read = widget[row.reader];
        let value: DesignValue = null;
        if (typeof read === "function") {
          try {
            value = storedValue((read as () => unknown).call(widget));
          } catch (error) {
            problems.push(`${where}: reading ${row.reader}() failed: ${String(error)}`);
          }
        } else problems.push(`${where}: ${row.reader} is not a reader.`);
        return {
          ...row,
          default: value,
          ...(defaultTag === DERIVED_DEFAULT ? { derived: true as const } : {}),
        };
      });
      widget.dispose?.();
      const events = lineage(c, classes)
        .flatMap((k) => k.events)
        .filter(
          (e, i, all) =>
            e.design && !omitted(c).has(e.name) && all.findIndex((x) => x.name === e.name) === i,
        )
        .map((e) => ({ name: e.name, description: e.description, sample: e.sample }));
      // The default event (what double-clicking the control in a designer
      // writes a handler for) comes first: `event=` names it.
      const first = tag.get("event");
      if (first !== undefined) {
        const at = events.findIndex((e) => e.name === first);
        if (at < 0) problems.push(`${where}: event=${first} is not one of its events.`);
        else events.unshift(...events.splice(at, 1));
      }
      const flowBy = c.control.flowBy;
      if (flowBy) {
        const rowOf = (key: string) => withDefaults.find((r) => r.key === key);
        const direction = rowOf(flowBy.direction);
        if (
          direction?.kind !== "enum" ||
          !["row", "column", "grid"].every((v) => direction.options?.some((o) => o.value === v))
        )
          problems.push(
            `${where}: @wren-container flow=${flowBy.direction} names no enum row taking row, column and grid.`,
          );
        if (flowBy.columns !== undefined && rowOf(flowBy.columns)?.kind !== "number")
          problems.push(`${where}: @wren-container columns=${flowBy.columns} names no number row.`);
        if (flowBy.rowSizes !== undefined && rowOf(flowBy.rowSizes)?.kind !== "text")
          problems.push(`${where}: @wren-container rowSizes=${flowBy.rowSizes} names no text row.`);
      }
      const cellSlots = cellSlotsOf(c, classes, problems);
      controls.push({
        widget: c.name,
        module: c.module,
        file: c.file,
        category: c.control.category,
        ...(toolbox === "hidden" ? { toolbox: "hidden" as const } : {}),
        icon,
        size: size(tag.get("size"), { width: 100, height: 30 }),
        ...(Object.keys(sizing).length ? { sizing } : {}),
        min: size(tag.get("min"), { width: 8, height: 8 }),
        container:
          c.control.container ?? (c.control.slots?.length || cellSlots.length ? "place" : null),
        flow: c.control.flow ?? null,
        ...(flowBy ? { flowBy } : {}),
        slots: [...(c.control.slots ?? []), ...cellSlots],
        rows: withDefaults,
        events,
        ...templateOf(c, classes),
        ...designerFacts(c, classes, problems),
      });
    }
  // Component-tray kinds (`@wren-tray`, F16 § 4): every settable property
  // is a row (its default from @wren-default, else none), every hook an
  // event; nothing is built — an item is made at run time from its rows.
  for (const m of program.modules)
    for (const c of m.classes) {
      if (!c.tray) continue;
      const where = `${c.file}: ${c.name} @wren-tray`;
      const tag = pairs(c.tray.spec, where, problems);
      const icon = tag.get("icon");
      if (!icon || !iconAsset(icon))
        problems.push(
          `${where}: no tray glyph — give the class @wren-tray icon=<a px- icon> (sdk/platform/renderer/icon-assets.ts).`,
        );
      const rows: DesignRow[] = [];
      for (const k of lineage(c, classes))
        for (const p of k.props) {
          if (p.readOnly || rows.some((r) => r.key === p.name)) continue;
          const kind = kindOf(p.type);
          if (!kind) continue;
          const dflt = p.design?.default;
          rows.push({
            key: p.name,
            label: words(p.name),
            description: p.description,
            kind,
            ...(kind === "enum" && p.type.k === "enum"
              ? { options: p.type.options.map((value) => ({ value, label: words(value) })) }
              : {}),
            default: dflt !== undefined ? (literal(dflt) as DesignValue) : null,
            setter: p.sugar?.set ?? p.name,
            reader: p.sugar?.get ?? p.name,
          });
        }
      const events = lineage(c, classes)
        .flatMap((k) => k.events)
        .filter((e, i, all) => all.findIndex((x) => x.name === e.name) === i)
        .map((e) => ({ name: e.name, description: e.description, sample: e.sample }));
      controls.push({
        widget: c.name,
        module: c.module,
        file: c.file,
        category: "Components",
        icon: icon ?? "",
        size: { width: 0, height: 0 },
        min: { width: 0, height: 0 },
        container: null,
        flow: null,
        slots: [],
        rows: rows.sort((a, b) => a.label.localeCompare(b.label)),
        events,
        tray: true,
        ...(c.trayDispose !== undefined ? { trayDispose: c.trayDispose } : {}),
      });
    }
  problems.push(...checkDesigners(controls));
  return { controls: controls.sort((a, b) => a.widget.localeCompare(b.widget)), problems };
}

const HEADER = (from: string) =>
  `// GENERATED by scripts/build-wren-bindings.mjs from ${from}. Do not edit:\n// change the TypeScript (@wren-control, @wren-design, @wren-default) and regenerate.\n\n`;

/** The designer files: one per control, and an index. */
export function emitDesigner(controls: readonly DesignerControl[]): GeneratedFiles {
  const files: GeneratedFiles = new Map();
  const dir = `${GENERATED_DIR}/designer`;
  for (const c of controls)
    files.set(
      `${dir}/${c.widget}.ts`,
      `${HEADER(c.file)}import type { DesignerControl } from "../../bindings/designer.ts";\n\nexport const ${c.widget}Design: DesignerControl = ${JSON.stringify(c, null, 2)};\n`,
    );
  const names = controls.map((c) => `${c.widget}Design`);
  files.set(
    `${dir}/index.ts`,
    `${HEADER("every @wren-control widget")}import type { DesignerControl } from "../../bindings/designer.ts";\n${controls
      .map((c) => `import { ${c.widget}Design } from "./${c.widget}.ts";`)
      .join(
        "\n",
      )}\n\n/** Every control a designer places, by widget name. */\nexport const DESIGNER_CONTROLS: readonly DesignerControl[] = [${names.join(", ")}];\n`,
  );
  return files;
}
