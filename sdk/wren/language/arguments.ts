import { defined as checkedInvariant } from "../invariants.ts";
import { propertyAt } from "../../std/record.ts";
import { itemAt } from "../../std/array.ts";
// Argument completions (docs/superpowers/plans/2026-09-29-wren-type-hints.md
// § 3.5, § 4.1): the values a binding's parameter takes, offered where the
// caret is. The service finds the call and the parameter's declared type
// (./service.ts `argumentCompletions`); this module reads the literals the
// caret is inside and turns a type into options. Pure and headless.
//
//     Dialog.prompt("Name?", { "title": "Ask", "|  → the record's other keys
//     text1.align("|                               → "left", "center", "right"
//     Http.fetch(url, { "method": "|               → the method field's values

import type { Token } from "../outline.ts";
import { nonNull, type Type } from "../typing/model.ts";
import { printType } from "../typing/print.ts";

/** One literal between the call and the caret, outermost first. */
export type ArgumentStep =
  /** An item of a list literal. */
  | { readonly kind: "element" }
  /** A key of a map literal. */
  | { readonly kind: "key" }
  /** The value of the map literal's `key`. */
  | { readonly kind: "value"; readonly key: string };

export interface ArgumentOption {
  /** As the list shows it: `left` inside quotes, `"left"` outside. */
  readonly label: string;
  /** What accepting it writes, when not the label (`"title": `). */
  readonly apply?: string;
  readonly kind: "value" | "key";
  /** A key's type (`String or Null`). */
  readonly detail?: string;
}

/** The options at one place (1-based `line`/`col` where the word being
 *  completed starts: after the quote, inside a string). */
export interface ArgumentCompletions {
  readonly line: number;
  readonly col: number;
  readonly inString: boolean;
  /** Only these: inside a string, or at a map's key (where a name in
   *  scope is almost never what goes). */
  readonly exclusive: boolean;
  readonly options: readonly ArgumentOption[];
}

/** Tokens that come before a map literal's `{`. After anything else a brace
 *  opens a block (`list.each {`, `onClick {`). */
export const MAP_OPENERS: ReadonlySet<string> = new Set(["(", ",", ":", "[", "="]);

/** Whether the caret at `offset` is inside string token `tok` (a string the
 *  caret has not closed yet included). */
export function openString(tok: Token, offset: number): boolean {
  if (offset <= tok.start) return false;
  if (offset < tok.end) return true;
  const closed = tok.text.length >= 2 && tok.text.endsWith('"') && !tok.text.endsWith('\\"');
  return offset === tok.end && !closed;
}

/** What the part of the literal opened at `tokens[open]` up to token index
 *  `until` (exclusive) says about the place at `until`: an item of a list,
 *  a key of a map, or the value of a map's key. Null when a map's key is
 *  not a plain string (a computed key has no field). */
export function stepIn(tokens: readonly Token[], open: number, until: number): ArgumentStep | null {
  if (checkedInvariant(tokens[open], "required tokens[open]").text === "[")
    return { kind: "element" };
  let colon = -1;
  for (let j = open + 1, d = 0; j < until; j++) {
    const x = checkedInvariant(tokens[j], "required tokens[j]");
    if (x.kind !== "punct") continue;
    if (x.text === "(" || x.text === "[" || x.text === "{") d++;
    else if (x.text === ")" || x.text === "]" || x.text === "}") d--;
    else if (d === 0 && x.text === ",") colon = -1;
    else if (d === 0 && x.text === ":") colon = j;
  }
  if (colon < 0) return { kind: "key" };
  const key = itemAt(tokens, colon - 1);
  const name = key?.kind === "string" ? plainString(key.text) : null;
  return name === null ? null : { kind: "value", key: name };
}

/** The plain-string keys already written in the map literal opened at
 *  `tokens[open]`. */
export function keysWritten(tokens: readonly Token[], open: number): string[] {
  const out: string[] = [];
  for (let j = open + 1, d = 0; j < tokens.length; j++) {
    const x = checkedInvariant(tokens[j], "required tokens[j]");
    if (x.kind === "punct") {
      if (x.text === "(" || x.text === "[" || x.text === "{") d++;
      else if (x.text === ")" || x.text === "]" || x.text === "}") {
        if (d === 0) break;
        d--;
      }
      continue;
    }
    if (d === 0 && x.kind === "string" && tokens[j + 1]?.text === ":") {
      const name = plainString(x.text);
      if (name !== null) out.push(name);
    }
  }
  return out;
}

/** The type expected at the end of `steps` into a parameter of type
 *  `declared`, or null when the steps leave what the type describes. */
export function expectedAt(declared: Type, steps: readonly ArgumentStep[]): Type | null {
  let at: Type | null = declared;
  for (const step of steps) {
    if (!at) return null;
    if (step.kind === "key") return recordIn(at);
    if (step.kind === "element") {
      const list: Type | undefined = membersOf(at).find(
        (t) => t.kind === "class" && t.name === "List",
      );
      at = list?.kind === "class" ? (list.args?.[0] ?? null) : null;
    } else {
      const rec = recordIn(at);
      at = rec?.kind === "record" ? (propertyAt(rec.fields, step.key)?.type ?? null) : null;
    }
  }
  return at;
}

/** The options for the place `steps` lead to in a parameter of type
 *  `declared`: the keys not yet `written` at a key, the literals of the
 *  expected type anywhere else. Quoted when the caret is not inside a
 *  string. */
export function argumentOptions(
  declared: Type,
  steps: readonly ArgumentStep[],
  place: { readonly inString: boolean; readonly written: readonly string[] },
): ArgumentOption[] {
  const expected = expectedAt(declared, steps);
  if (!expected) return [];
  if (steps.at(-1)?.kind === "key") {
    if (expected.kind !== "record") return [];
    return Object.entries(expected.fields)
      .filter(([name]) => !place.written.includes(name))
      .map(([name, field]) => ({
        label: place.inString ? name : JSON.stringify(name),
        ...(place.inString ? {} : { apply: `${JSON.stringify(name)}: ` }),
        kind: "key",
        // An optional key's type says `or Null` because the key may be
        // left out: "optional" says that once.
        detail: field.optional
          ? `optional ${printType(nonNull(field.type) ?? field.type)}`
          : printType(field.type),
      }));
  }
  const out: ArgumentOption[] = [];
  for (const t of membersOf(expected)) {
    if (t.kind !== "literal") continue;
    // A number is no string: inside quotes only strings are offered.
    if (place.inString && typeof t.value !== "string") continue;
    out.push({
      label: place.inString ? String(t.value) : printType(t),
      kind: "value",
    });
  }
  return out;
}

/** A type's alternatives, `Null` left out. */
function membersOf(t: Type): readonly Type[] {
  const rest = nonNull(t);
  if (!rest) return [];
  return rest.kind === "union" ? rest.of : [rest];
}

function recordIn(t: Type): Type | null {
  return membersOf(t).find((x) => x.kind === "record") ?? null;
}

/** A string token's value when it has no escapes or interpolation. */
function plainString(text: string): string | null {
  const m = /^"([^"\\%]*)"$/.exec(text);
  return m ? checkedInvariant(m[1], "required m[1]") : null;
}
