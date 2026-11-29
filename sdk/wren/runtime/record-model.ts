import { defined as checkedInvariant } from "../invariants.ts";
// A project's Records (F16 § 3): project-level types edited in Wrench. Each
// generates, into the prelude, an annotated Wren class whose fields are
// std/signal cells (`todo.done` is a `Signal(of Bool)`), a `<Name>Data` T9
// record for its plain shape (what JSON, a Store's file and a YoreLink list
// carry), and its validation rules as the computed `problems` / `valid`.
// Pure: the file form, the text the Fields and Rules editors read and
// write, and the generated source. No DOM, no VM.

import type { LangClass, LangMember, Type } from "../language/types.ts";
import { parseType } from "../typing/parse.ts";
import { CLASS_NAME_RE, CONTROL_NAME_RE, FormParseError } from "./names.ts";
import type { YamlRecord } from "./project-yaml.ts";

/** One field: its name, its type in the annotation notation, and the Wren
 *  expression a new record starts it at (absent: the constructor takes it). */
export interface RecordField {
  readonly name: string;
  readonly type: string;
  readonly default?: string;
}

/** One validation rule: a Bool formula in the record's own scope (its
 *  fields are cells: `text.value.trim() != ""`) and the message `problems`
 *  carries while it is false. */
export interface RecordRule {
  readonly when: string;
  readonly message: string;
}

export interface RecordUnit {
  readonly id: string;
  /** The class it generates (`Todo`); `<Name>Data` is its plain shape. */
  readonly name: string;
  readonly fields: readonly RecordField[];
  readonly rules: readonly RecordRule[];
}

/** A type written in the notation, as a Type — or null when the text is
 *  not one. For the app-facing side (a tray item's Type row). */
export function parseTypeText(text: string): Type | null {
  return parseType(text);
}

/** The T9 record a Record's plain shape is declared as. */
export function dataRecordName(name: string): string {
  return `${name}Data`;
}

/** Members every generated class has: a field may not take their names. */
export const RECORD_MEMBER_NAMES: ReadonlySet<string> = new Set([
  "new",
  "from",
  "data",
  "problems",
  "valid",
  "toString",
  "type",
  "is",
]);

/** The Fields editor's text: `name as Type` or `name as Type = default`, one per line. */
export function formatFields(fields: readonly RecordField[]): string {
  return fields
    .map((f) => `${f.name} as ${f.type}${f.default !== undefined ? ` = ${f.default}` : ""}`)
    .join("\n");
}

/** What the Fields text says, or why it cannot be. A type is checked by the
 *  notation's parser; a default is kept as the expression written. */
export function parseFields(text: string): RecordField[] | string {
  const out: RecordField[] = [];
  for (const line of text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s+as\s+(.+)$/.exec(line);
    if (!m) return `"${line}" is not name as Type (like text as String, or done as Bool = false).`;
    const name = checkedInvariant(m[1], "required m[1]");
    let rest = checkedInvariant(m[2], "required m[2]").trim();
    let dflt: string | undefined;
    const eq = rest.indexOf("=");
    if (eq >= 0) {
      dflt = rest.slice(eq + 1).trim();
      rest = rest.slice(0, eq).trim();
      if (!dflt)
        return `${name}: nothing follows the = (write the value a new record starts with).`;
    }
    if (!CONTROL_NAME_RE.test(name) || name.endsWith("_"))
      return `"${name}" is not a field name: start it with a lowercase letter (one ending in _ is private).`;
    if (RECORD_MEMBER_NAMES.has(name))
      return `${name} is a member every record has; pick another name.`;
    if (out.some((f) => f.name === name)) return `${name} is listed twice.`;
    if (!rest || !parseType(rest))
      return `${name}: "${rest}" is not a type (like String, Num, Bool, List(of String)).`;
    out.push({ name, type: rest, ...(dflt !== undefined ? { default: dflt } : {}) });
  }
  return out;
}

/** The Rules editor's text: `when => message`, one per line. */
export function formatRules(rules: readonly RecordRule[]): string {
  return rules.map((r) => `${r.when} => ${r.message}`).join("\n");
}

/** What the Rules text says, or why it cannot be. */
export function parseRules(text: string): RecordRule[] | string {
  const out: RecordRule[] = [];
  for (const line of text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)) {
    const at = line.indexOf("=>");
    if (at < 0)
      return `"${line}" is not when => message (like text.value.trim() != "" => A todo needs text.).`;
    const when = line.slice(0, at).trim();
    const message = line.slice(at + 2).trim();
    if (!when) return `A rule needs a formula before its =>.`;
    if (!message) return `A rule needs a message after its =>.`;
    out.push({ when, message });
  }
  return out;
}

/** A readable reason a Record name is unusable, or null. */
export function recordNameShape(name: string): string | null {
  if (!CLASS_NAME_RE.test(name))
    return "Record names start with a capital letter and use only letters, digits, and underscores.";
  if (name.endsWith("Data"))
    return `${name} ends in Data, which is how a Record's plain shape is named (${name.slice(0, -4)}Data); pick another name.`;
  return null;
}

function wrenString(text: string): string {
  return JSON.stringify(text);
}

/** The Wren the prelude compiles for one Record: its T9 record, then its
 *  class — cells per field, `from`/`data` between the two shapes, `problems`
 *  and `valid` from its rules. Every member is annotated, so the language
 *  service reads the same text (recordLangClasses below). */
export function recordSource(unit: RecordUnit): string {
  const data = dataRecordName(unit.name);
  const required = unit.fields.filter((f) => f.default === undefined);
  const lines: string[] = [];
  lines.push(
    `record ${data} { ${unit.fields.map((f) => `${f.name} as ${f.type}`).join(", ")} }`,
    `class ${unit.name} {`,
    `  construct new(${required.map((f) => `${f.name} as ${f.type}`).join(", ")}) {`,
    ...unit.fields.map(
      (f) => `    _${f.name} = Signal.new(${f.default === undefined ? f.name : f.default})`,
    ),
    "  }",
    `  static from(data as ${data}) as ${unit.name} {`,
    `    var r = ${unit.name}.new(${required.map((f) => `data[${wrenString(f.name)}]`).join(", ")})`,
    ...unit.fields
      .filter((f) => f.default !== undefined)
      .map(
        (f) =>
          `    if (data.containsKey(${wrenString(f.name)})) r.${f.name}.set(data[${wrenString(f.name)}])`,
      ),
    "    return r",
    "  }",
    ...unit.fields.map((f) => `  ${f.name} as Signal(of ${f.type}) { _${f.name} }`),
    // A cell by its field's name: what a Store's undo writes back through.
    "  cell_(name) {",
    ...unit.fields.map((f) => `    if (name == ${wrenString(f.name)}) return _${f.name}`),
    "    return null",
    "  }",
    `  data as ${data} {`,
    `    return {${unit.fields.map((f) => `${wrenString(f.name)}: _${f.name}.value`).join(", ")}}`,
    "  }",
    "  problems as Computed(of List(of String)) {",
    `    if (_problems == null) _problems = Signal.computed(Fn.new { problems_() }, ${wrenString(`${unit.name}.problems`)})`,
    "    return _problems",
    "  }",
    "  problems_() {",
    "    var out = []",
    ...unit.rules.map((r) => `    if (!(${r.when})) out.add(${wrenString(r.message)})`),
    "    return out",
    "  }",
    "  valid as Bool { problems.value.isEmpty }",
    // Fields in declaration order (a Map prints in hash order).
    `  toString as String { "${unit.name}(${unit.fields.map((f) => `${f.name}: %(_${f.name}.value)`).join(", ")})" }`,
    "}",
  );
  return lines.join("\n");
}

/** The project's Records (F16 § 3), each as the class its prelude
 *  generates (recordSource above): a cell per field, `from` and
 *  `data` between the class and its `<Name>Data` plain shape (an inline
 *  record type, so `data["nmae"]` is an unknown-key), `problems` and
 *  `valid`. Go to Definition opens the declaration. */
export function recordLangClasses(records: readonly RecordUnit[]): LangClass[] {
  const any: Type = { kind: "any" };
  const cls = (name: string, args?: readonly Type[]): Type =>
    args ? { kind: "class", name, args } : { kind: "class", name };
  return records.map((r): LangClass => {
    const data = dataRecordName(r.name);
    const fieldType = (f: RecordUnit["fields"][number]): Type => parseType(f.type) ?? any;
    const dataType: Type = {
      kind: "record",
      name: data,
      fields: Object.fromEntries(r.fields.map((f) => [f.name, { type: fieldType(f) }])),
    };
    const required = r.fields.filter((f) => f.default === undefined);
    const members: LangMember[] = [
      {
        name: "new",
        kind: "constructor",
        isStatic: true,
        display: `new(${required.map((f) => f.name).join(", ")})`,
        typed: `new(${required.map((f) => `${f.name} as ${f.type}`).join(", ")})`,
        description: `A new ${r.name}: the fields without a default are its arguments, in order; the others start at their defaults.`,
        params: required.map((f) => ({ name: f.name, type: fieldType(f) })),
        returns: cls(r.name),
      },
      {
        name: "from",
        kind: "method",
        isStatic: true,
        display: "from(data)",
        typed: `from(data as ${data}) as ${r.name}`,
        description: `A ${r.name} from its plain shape: a Map with its fields' keys, as JSON, a Store's file or a shared list carries it.`,
        params: [{ name: "data", type: dataType }],
        returns: cls(r.name),
      },
      ...r.fields.map(
        (f): LangMember => ({
          name: f.name,
          kind: "getter",
          isStatic: false,
          display: f.name,
          typed: `${f.name} as Signal(of ${f.type})`,
          description: `Its ${f.name} cell: .value reads it, .set(v) changes it, and a property bound to it follows it.${f.default !== undefined ? ` Starts at ${f.default}.` : ""}`,
          returns: cls("Signal", [fieldType(f)]),
        }),
      ),
      {
        name: "data",
        kind: "getter",
        isStatic: false,
        display: "data",
        typed: `data as ${data}`,
        description: `Its plain shape: a Map of its fields' values, by name (what JSON and a Store write).`,
        returns: dataType,
      },
      {
        name: "problems",
        kind: "getter",
        isStatic: false,
        display: "problems",
        typed: "problems as Computed(of List(of String))",
        description:
          "The messages of its rules that do not hold, in order: a Computed, so a label bound to it follows every change.",
        returns: cls("Computed", [cls("List", [cls("String")])]),
      },
      {
        name: "valid",
        kind: "getter",
        isStatic: false,
        display: "valid",
        typed: "valid as Bool",
        description: "Whether every rule holds (problems is empty).",
        returns: cls("Bool"),
      },
      {
        name: "toString",
        kind: "getter",
        isStatic: false,
        display: "toString",
        typed: "toString as String",
        description: "The record and its fields, as text.",
        returns: cls("String"),
      },
    ];
    return {
      name: r.name,
      origin: "model",
      superclass: "Object",
      description: `The Record ${r.name}: ${r.fields.map((f) => `${f.name} as ${f.type}`).join(", ") || "no fields yet"}. Each field is a cell (a Signal) a property can bind to; ${data} is its plain shape.`,
      members,
      definition: { kind: "declaration", className: r.name },
      library: "Wrench project Records",
    };
  });
}

/** The file form of one Record. */
export function recordRecord(unit: RecordUnit): YamlRecord {
  return {
    id: unit.id,
    name: unit.name,
    fields: unit.fields.map((f) => ({
      name: f.name,
      type: f.type,
      ...(f.default !== undefined ? { default: f.default } : {}),
    })),
    ...(unit.rules.length
      ? { rules: unit.rules.map((r) => ({ when: r.when, message: r.message })) }
      : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, what: string): string {
  if (typeof value !== "string") throw new FormParseError(`${what} must be a string.`);
  return value;
}

/** One `records[]` entry of a project file. */
export function parseRecordUnit(raw: Record<string, unknown>, at: string): RecordUnit {
  const name = str(raw.name, `${at}name`);
  const shape = recordNameShape(name);
  if (shape) throw new FormParseError(`${at}name "${name}": ${shape}`);
  const rawFields = raw.fields ?? [];
  if (!Array.isArray(rawFields)) throw new FormParseError(`${at}fields must be an array.`);
  const fields: RecordField[] = rawFields.map((entry: unknown, i) => {
    const where = `${at}fields[${String(i)}].`;
    if (!isRecord(entry)) throw new FormParseError(`${at}fields[${String(i)}] must be an object.`);
    const field: RecordField = {
      name: str(entry.name, `${where}name`),
      type: str(entry.type, `${where}type`),
      ...(entry.default !== undefined ? { default: str(entry.default, `${where}default`) } : {}),
    };
    return field;
  });
  const checked = parseFields(formatFields(fields));
  if (typeof checked === "string") throw new FormParseError(`${at}fields: ${checked}`);
  const rawRules = raw.rules ?? [];
  if (!Array.isArray(rawRules)) throw new FormParseError(`${at}rules must be an array.`);
  const rules: RecordRule[] = rawRules.map((entry: unknown, i) => {
    const where = `${at}rules[${String(i)}].`;
    if (!isRecord(entry)) throw new FormParseError(`${at}rules[${String(i)}] must be an object.`);
    return {
      when: str(entry.when, `${where}when`),
      message: str(entry.message, `${where}message`),
    };
  });
  return { id: str(raw.id, `${at}id`), name, fields: checked, rules };
}
