import { defined } from "../invariants.ts";
// Wrench project files are YAML — pure, bun-tested, no DOM at load.
//
// Reading goes through the vendored `yaml` package with YAML_SCHEMA (YAML
// 1.2, core schema: no `yes`/`no` booleans, no custom tags, duplicate keys
// refused). Writing is our own canonical emitter, whose quoting rule is
// written against that same schema, because a project file must come out the same
// bytes every time and a one-line code edit must be a one-line diff:
//
// - block style throughout: a mapping is `key: value` lines, a list is `- `
//   items, an empty one `{}` / `[]`; two-space indent;
// - keys in the order the record builders put them (form-model's
//   formRecord / controlRecord / commandRecord / popupRecord, project-model's
//   serializeProject: a fixed structural order, then alphabetical);
// - a multi-line string (form and module code, a multi-line Text or list)
//   is a `|` block literal, so its lines are the file's lines — no escaping;
// - a one-line string is plain only when nothing could read it as anything
//   but that string, and double-quoted otherwise (`"true"`, `"0012"`, `"~"`,
//   `"2026-09-24"`, `"#336699"`, `""`, a leading or trailing space, …).
//   YAML 1.1's boolean words (`y`, `n`, `yes`, `no`, `on`, `off`) are plain
//   strings in 1.2 core, so they are written bare: a control's `y: 30` sits
//   next to its `x: 70`, and a Label whose Text is `yes` is `text: yes`.

import { parse } from "../../../vendor/yaml/yaml.mjs";

/** A value the emitter writes: what a project record holds. */
export type YamlValue = string | number | boolean | null | readonly YamlValue[] | YamlRecord;
/** A mapping; an `undefined` entry is left out. */
export interface YamlRecord {
  readonly [key: string]: YamlValue | undefined;
}

/** The one schema a project file is read in and written for: YAML 1.2, core.
 *  Named on the reader rather than left to the parser's defaults, and the
 *  writer's RESERVED words are this schema's. An explicit `schema` also wins
 *  over a `%YAML 1.1` directive in the file. */
export const YAML_SCHEMA = { version: "1.2", schema: "core" } as const;

/** Parse YAML text to plain values. Throws the parser's error. */
export function readYaml(text: string): unknown {
  return parse(text, { ...YAML_SCHEMA, uniqueKeys: true, maxAliasCount: 0 });
}

/** One YAML document for `value` (a mapping at the top), ending in a newline. */
export function writeYaml(value: YamlRecord): string {
  const lines: string[] = [];
  writeMapping(value, 0, lines);
  return lines.join("\n") + "\n";
}

// ── Scalars ─────────────────────────────────────────────────────────────────

/** Words YAML_SCHEMA reads as a boolean or null (core matches three casings
 *  of each; any casing is quoted, which costs nothing). YAML 1.1's `yes`/`no`/
 *  `on`/`off`/`y`/`n` are not here: in 1.2 core they are strings. */
const RESERVED = /^(?:true|false|null|~)$/i;

/** Characters a plain scalar may hold. It must start with a letter, `_` or
 *  `/`: that rules out every number, timestamp, `.inf`/`.nan`, and each
 *  indicator character (`-?:,[]{}#&*!|>'"%@`` ` ``). `:` and `#` are left out
 *  entirely (`a: b`, `a #b`). */
const PLAIN = /^[A-Za-z_/][A-Za-z0-9_ ./()+,'!?$&=<>;^~@*-]*$/;

function plainSafe(text: string): boolean {
  return PLAIN.test(text) && !text.endsWith(" ") && !RESERVED.test(text);
}

/** A character a `|` block (and a plain scalar) cannot carry as itself:
 *  C0 controls but tab and newline (a `\r` would be read as a line break),
 *  DEL, the C1 controls, the byte-order mark, the non-characters and lone
 *  surrogates. They go in a double-quoted string as escapes. */
function unprintable(code: number): boolean {
  return (
    (code < 0x20 && code !== 0x09 && code !== 0x0a) ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0xfeff ||
    code === 0xfffe ||
    code === 0xffff ||
    (code >= 0xd800 && code <= 0xdfff) // a lone surrogate (a pair is one code point)
  );
}

/** Whether any character of `text` is one only an escape can carry. */
function hasUnprintable(text: string): boolean {
  for (const ch of text)
    if (unprintable(defined(ch.codePointAt(0), "ch.codePointAt(0) must exist"))) return true;
  return false;
}

const ESCAPES: Record<string, string> = {
  "\\": "\\\\",
  '"': '\\"',
  "\n": "\\n",
  "\t": "\\t",
  "\r": "\\r",
  "\0": "\\0",
};

function quoted(text: string): string {
  let out = '"';
  for (const ch of text) {
    const known = ESCAPES[ch];
    if (known) out += known;
    else if (unprintable(defined(ch.codePointAt(0), "ch.codePointAt(0) must exist"))) {
      const code = defined(ch.codePointAt(0), "ch.codePointAt(0) must exist");
      out += code <= 0xff ? `\\x${hex(code, 2)}` : `\\u${hex(code, 4)}`;
    } else out += ch;
  }
  return out + '"';
}

function hex(n: number, width: number): string {
  return n.toString(16).toUpperCase().padStart(width, "0");
}

function scalar(value: string | number | boolean | null): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error(`A project file cannot hold the number ${String(value)}.`);
    return String(value);
  }
  return plainSafe(value) ? value : quoted(value);
}

/** A string written as a `|` block: it has more than one line and every
 *  character is one a block can carry. */
function isBlock(value: YamlValue | undefined): value is string {
  return typeof value === "string" && multiline(value) && !hasUnprintable(value);
}

/** `|` with its chomping indicator (strip `-` without a final newline, clip
 *  with exactly one, keep `+` with more) and, when the first non-empty line
 *  starts with a space, an explicit indentation indicator (the reader would
 *  otherwise take those spaces as the block's indentation). */
function blockHeader(text: string): string {
  const firstLine = text.split("\n").find((l) => l !== "") ?? "";
  const indent = firstLine.startsWith(" ") ? "2" : "";
  const chomp = !text.endsWith("\n") ? "-" : text.endsWith("\n\n") ? "+" : "";
  return `|${indent}${chomp}`;
}

/** Text with more than one line that is not all line breaks (a block of only
 *  empty lines reads back as ""). */
function multiline(text: string): boolean {
  return text.includes("\n") && /[^\n]/.test(text);
}

function writeBlock(text: string, indent: number, lines: string[]): void {
  const pad = " ".repeat(indent);
  // The final newline(s) are the chomping indicator's business, except a
  // kept block's extra empty lines, which stay as lines.
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  for (const line of body.split("\n")) lines.push(line === "" ? "" : pad + line);
}

// ── Structure ───────────────────────────────────────────────────────────────

function isMapping(value: YamlValue): value is YamlRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function key(name: string): string {
  return plainSafe(name) ? name : quoted(name);
}

/** `value` after `lead` (`key:` or `-`) on one line, or opening a block that
 *  follows at `indent`. */
function writeValue(lead: string, value: YamlValue, indent: number, lines: string[]): void {
  if (Array.isArray(value)) {
    if (!value.length) return void lines.push(`${lead} []`);
    lines.push(lead);
    writeSequence(value, indent, lines);
  } else if (isMapping(value)) {
    if (!Object.values(value).some((v) => v !== undefined)) return void lines.push(`${lead} {}`);
    lines.push(lead);
    writeMapping(value, indent, lines);
  } else if (isBlock(value)) {
    lines.push(`${lead} ${blockHeader(value)}`);
    writeBlock(value, indent, lines);
  } else lines.push(`${lead} ${scalar(value as string | number | boolean | null)}`);
}

function writeMapping(map: YamlRecord, indent: number, lines: string[]): void {
  const pad = " ".repeat(indent);
  for (const [name, value] of Object.entries(map))
    if (value !== undefined) writeValue(`${pad}${key(name)}:`, value, indent + 2, lines);
}

function writeSequence(list: readonly YamlValue[], indent: number, lines: string[]): void {
  const pad = " ".repeat(indent);
  for (const item of list) {
    if (isMapping(item) && Object.values(item).some((v) => v !== undefined)) {
      // `- first: …` then the rest of the mapping under it.
      const start = lines.length;
      writeMapping(item, indent + 2, lines);
      lines[start] = `${pad}- ${defined(lines[start], "required lines[start]").slice(indent + 2)}`;
    } else writeValue(`${pad}-`, item, indent + 2, lines);
  }
}
