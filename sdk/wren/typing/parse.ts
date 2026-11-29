import { defined } from "../invariants.ts";
// A written type → a Type (./model.ts). The notation is the fork's grammar
// (docs/superpowers/plans/2026-09-29-wren-type-hints.md § 2.3):
//
//     type    = primary { "or" primary }
//     primary = NAME [ "(" "of" type { "," type } ")" ]
//             | "Fn" "(" [ type { "," type } ] ")" [ "as" type ]
//             | STRING | ["-"] NUMBER | "(" type ")"
//
// A name is a class unless the caller says otherwise: a type parameter in
// scope (`T`), a record the program declares, or `Any`. Malformed text (a
// half-typed annotation) is null, never a guess.

import { tokenize, type Token } from "../outline.ts";
import { ANY, cls, fn, literal, param, union, type Type } from "./model.ts";

export interface ParseOptions {
  /** Type parameters in scope: those names are `param`s. */
  readonly typeParams?: ReadonlySet<string>;
  /** A name the program gives a type of its own (a record), or null. */
  readonly named?: (name: string) => Type | null;
}

/** The type `text` writes, or null when it is not one. */
export function parseType(text: string, options: ParseOptions = {}): Type | null {
  const tokens = tokenize(text);
  const reader = new TypeReader(tokens, options);
  const type = reader.type();
  return type && reader.at === tokens.length ? type : null;
}

/** Reads one type from a token list, from `at`. */
export class TypeReader {
  at = 0;
  constructor(
    private readonly tokens: readonly Token[],
    private readonly options: ParseOptions = {},
    start = 0,
  ) {
    this.at = start;
  }

  private peek(offset = 0): Token | undefined {
    return this.tokens[this.at + offset];
  }
  private word(text: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t?.kind === "ident" && t.text === text;
  }
  private punct(text: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t?.kind === "punct" && t.text === text;
  }

  /** A type and every `or` after it, or null. */
  type(): Type | null {
    const first = this.primary();
    if (!first) return null;
    const parts = [first];
    while (this.word("or")) {
      this.at++;
      const next = this.primary();
      if (!next) return null;
      parts.push(next);
    }
    return union(...parts);
  }

  /** A comma-separated list up to and past `)`, or null. */
  private list(allowEmpty: boolean): Type[] | null {
    const out: Type[] = [];
    if (this.punct(")")) {
      this.at++;
      return allowEmpty ? out : null;
    }
    for (;;) {
      const t = this.type();
      if (!t) return null;
      out.push(t);
      if (this.punct(",")) {
        this.at++;
        continue;
      }
      if (!this.punct(")")) return null;
      this.at++;
      return out;
    }
  }

  private primary(): Type | null {
    const t = this.peek();
    if (!t) return null;
    if (this.punct("(")) {
      this.at++;
      const inner = this.type();
      if (!inner || !this.punct(")")) return null;
      this.at++;
      return inner;
    }
    if (t.kind === "string") {
      this.at++;
      const value = stringValue(t.text);
      return value === null ? null : literal(value);
    }
    const negative = this.punct("-") && this.peek(1)?.kind === "number";
    if (negative || t.kind === "number") {
      if (negative) this.at++;
      const value = Number(defined(this.peek(), "this.peek() must exist").text);
      this.at++;
      return Number.isFinite(value) ? literal(negative ? -value : value) : null;
    }
    if (t.kind !== "ident" || t.text === "or" || t.text === "as" || t.text === "of") return null;
    this.at++;
    const name = t.text;
    if (name === "Fn" && this.punct("(")) {
      this.at++;
      const params = this.list(true);
      if (!params) return null;
      if (!this.word("as")) return fn(params);
      this.at++;
      const returns = this.type();
      return returns ? fn(params, returns) : null;
    }
    let args: Type[] | undefined;
    if (this.punct("(")) {
      if (!this.word("of", 1)) return null;
      this.at += 2;
      const list = this.list(false);
      if (!list) return null;
      args = list;
    }
    if (name === "Any") return args ? null : ANY;
    if (this.options.typeParams?.has(name)) return args ? null : param(name);
    const named = this.options.named?.(name);
    if (named) return named;
    return cls(name, args);
  }
}

/** A plain string token's value (no interpolation), or null. */
function stringValue(text: string): string | null {
  if (!text.startsWith('"') || !text.endsWith('"') || text.length < 2) return null;
  const body = text.slice(1, -1);
  if (body.includes("%(")) return null;
  try {
    return JSON.parse(`"${body}"`) as string;
  } catch {
    return null;
  }
}
