// Wrench's code navigation — pure, bun-tested. What the Code tab folds, what
// a hover over a name says about it, and where Go to Definition goes. All of
// it reads the outline (code-model.ts) and the completion vocabulary the
// editor already has (prelude.ts's symbols carry the object model's own
// descriptions), so there is no second index of anything.

import type { CodeEditorCompletionSymbol, CodeEditorFoldRange } from "../../../sdk/gui/toolkit.ts";
import {
  outline,
  type Outline,
  type OutlineClass,
  type OutlineMember,
} from "../../wrench-runtime/code-model.ts";
import { wrenchClasses } from "../../wrench-runtime/object-model.ts";

/** Every class and every member that spans more than one line. */
export function foldRegions(tree: Outline): CodeEditorFoldRange[] {
  const out: CodeEditorFoldRange[] = [];
  for (const cls of tree.classes) {
    if (cls.endLine > cls.startLine) out.push({ from: cls.startLine, to: cls.endLine });
    for (const m of cls.members)
      if (m.endLine > m.startLine) out.push({ from: m.startLine, to: m.endLine });
  }
  return out;
}

/** One form's or module's code, as navigation sees it. */
export interface CodeUnit {
  readonly id: string;
  /** Its class: the form's name, or the module's. */
  readonly className: string;
  readonly source: string;
}

/** A place in one unit's code, 1-based. */
export interface CodeTarget {
  readonly unit: string;
  readonly line: number;
  readonly col: number;
}

/** What a hover shows: a headline, the documentation under it, and the class
 *  Help documents it under — Wrench's own, or a library class (the Wren
 *  stdlib, a scriptable app's). Help finds the page from the name. */
export interface HoverDoc {
  readonly text: string;
  readonly detail?: string;
  readonly helpClass?: string;
}

const SELF = new Set(["this", "Me"]);

function parts(expression: string): string[] {
  return expression.split(".").filter(Boolean);
}

function memberNamed(cls: OutlineClass, name: string): OutlineMember | null {
  return cls.members.find((m) => m.name === name) ?? null;
}

function classNamed(
  units: readonly CodeUnit[],
  trees: ReadonlyMap<string, Outline>,
  name: string,
): { unit: CodeUnit; cls: OutlineClass } | null {
  for (const unit of units) {
    const cls = trees.get(unit.id)?.classes.find((c) => c.name === name);
    if (cls) return { unit, cls };
  }
  return null;
}

function colOf(source: string, line: number, name: string): number {
  const text = source.split("\n")[line - 1] ?? "";
  const at = text.indexOf(name);
  return at < 0 ? 1 : at + 1;
}

function outlines(units: readonly CodeUnit[]): Map<string, Outline> {
  return new Map(units.map((u) => [u.id, outline(u.source)]));
}

/** The member or class an expression names, in the project's own code:
 *  `foo` / `Me.foo` / `this.foo` (the current unit's class), `Module1` or
 *  `Form2` (a class), `Module1.helper` / `Forms.Form2.foo` (a class's
 *  member). Null for anything that is not the user's code — a control, a
 *  library class, a Wren built-in. */
export function definitionOf(
  expression: string,
  current: string,
  units: readonly CodeUnit[],
): CodeTarget | null {
  let names = parts(expression);
  if (names[0] === "Forms") names = names.slice(1);
  if (names.length === 0) return null;
  const trees = outlines(units);
  const here = units.find((u) => u.id === current);
  const hereClass = here
    ? trees.get(here.id)?.classes.find((c) => c.name === here.className)
    : null;
  const memberTarget = (unit: CodeUnit, m: OutlineMember): CodeTarget => {
    const line = m.startLine;
    return { unit: unit.id, line, col: colOf(unit.source, line, m.name) };
  };
  const classTarget = (unit: CodeUnit, cls: OutlineClass): CodeTarget => ({
    unit: unit.id,
    line: cls.startLine,
    col: cls.nameStart - unit.source.lastIndexOf("\n", cls.nameStart - 1),
  });
  const [first, second] = names.length > 2 ? names.slice(-2) : names;
  if (!first) return null;
  if (second === undefined) {
    if (here && hereClass) {
      const m = memberNamed(hereClass, first);
      if (m) return memberTarget(here, m);
    }
    const found = classNamed(units, trees, first);
    return found ? classTarget(found.unit, found.cls) : null;
  }
  if (SELF.has(first)) {
    const m = here && hereClass ? memberNamed(hereClass, second) : null;
    return here && m ? memberTarget(here, m) : null;
  }
  const found = classNamed(units, trees, first);
  const m = found ? memberNamed(found.cls, second) : null;
  return found && m ? memberTarget(found.unit, m) : null;
}

/** Wrench's own classes (Form, every control type, the library): the ones
 *  Help has a page for under the Wrench object model. */
const WRENCH_CLASSES: ReadonlySet<string> = new Set(wrenchClasses().map((c) => c.name));

/** The Wrench class a completion symbol is, when it is one: `Me` is a Form,
 *  a control is its type, a library class is itself. */
function wrenchClassOf(symbol: CodeEditorCompletionSymbol): string | null {
  if (symbol.name === "Me") return "Form";
  if (WRENCH_CLASSES.has(symbol.name)) return symbol.name;
  if (symbol.kind === "object" && symbol.detail && WRENCH_CLASSES.has(symbol.detail))
    return symbol.detail;
  return null;
}

/** The class Help documents a symbol under: its Wrench class, or the
 *  library class it is. The user's own classes have no Help page. */
function helpClassOf(
  symbol: CodeEditorCompletionSymbol,
  library: readonly CodeEditorCompletionSymbol[],
): string | undefined {
  return wrenchClassOf(symbol) ?? (library.includes(symbol) ? symbol.name : undefined);
}

/** `//` lines directly above a member: its documentation. */
function leadingComment(source: string, line: number): string {
  const lines = source.split("\n");
  const out: string[] = [];
  for (let n = line - 1; n >= 1; n--) {
    const text = (lines[n - 1] ?? "").trim();
    if (!text.startsWith("//")) break;
    out.unshift(text.replace(/^\/\/+\s?/, ""));
  }
  return out.join("\n");
}

/** A member as the user wrote its header: `total(bill, tip)`, a getter's
 *  bare name (`static helper`), a setter's `name=(value)`. The outline's
 *  own signature cannot tell a static getter from a method. */
export function memberHead(source: string, m: OutlineMember): string {
  // A getter has no parameter list after its name (`static helper { … }`);
  // the setter's name already ends in `=`.
  const header = source.slice(m.start).split("\n")[0] ?? "";
  const at = header.indexOf(m.name);
  const takesList =
    at >= 0 &&
    header
      .slice(at + m.name.length)
      .trimStart()
      .startsWith("(");
  const getter = m.kind === "getter" || (m.kind !== "setter" && !takesList);
  const head = getter ? m.name : `${m.name}(${m.params.join(", ")})`;
  return m.kind === "static" ? `static ${head}` : head;
}

function userDoc(unit: CodeUnit, cls: OutlineClass, m: OutlineMember | null): HoverDoc {
  if (!m) return { text: `class ${cls.name}`, detail: `Declared in ${unit.className}.` };
  const text = memberHead(unit.source, m);
  const comment = leadingComment(unit.source, m.startLine);
  const where = `Declared in ${cls.name}, line ${m.startLine}.`;
  return { text, detail: comment ? `${comment}\n${where}` : where };
}

function symbolDoc(
  symbol: CodeEditorCompletionSymbol,
  library: readonly CodeEditorCompletionSymbol[],
): HoverDoc {
  const helpClass = helpClassOf(symbol, library);
  const text =
    symbol.detail && symbol.detail !== symbol.name
      ? `${symbol.name}: ${symbol.detail}`
      : symbol.kind === "class"
        ? `class ${symbol.name}`
        : symbol.name;
  return {
    text,
    ...(symbol.info ? { detail: symbol.info } : {}),
    ...(helpClass ? { helpClass } : {}),
  };
}

/** What a hover over `expression` says: the user's own members and classes
 *  first (with their `//` comment), then the completion vocabulary — Me,
 *  controls, Forms, Wrench's library, the Wren stdlib, app classes — with
 *  the descriptions it carries. `library` is the part of `symbols` that is
 *  the Wren stdlib and app classes. Null when nothing is known about it. */
export function hoverDoc(
  expression: string,
  current: string,
  units: readonly CodeUnit[],
  symbols: readonly CodeEditorCompletionSymbol[],
  library: readonly CodeEditorCompletionSymbol[] = [],
): HoverDoc | null {
  const own = definitionOf(expression, current, units);
  if (own) {
    const unit = units.find((u) => u.id === own.unit)!;
    const tree = outline(unit.source);
    for (const cls of tree.classes) {
      if (cls.startLine === own.line) return userDoc(unit, cls, null);
      const m = cls.members.find((x) => x.startLine === own.line);
      if (m) return userDoc(unit, cls, m);
    }
  }
  const names = parts(expression);
  const [first, second] = names.length > 2 ? names.slice(-2) : names;
  if (!first) return null;
  const owner = symbols.find((s) => s.name === (first === "this" ? "Me" : first));
  if (second === undefined) return owner ? symbolDoc(owner, library) : null;
  const member = owner?.members.find((m) => m.name === second);
  if (!owner || !member) return null;
  const helpClass = helpClassOf(owner, library);
  // Headed by the class it belongs to: `Label.caption`, `Me` → `Form.…`.
  const cls = wrenchClassOf(owner) ?? owner.name;
  return {
    text: `${cls}.${member.detail ?? member.name}`,
    ...(member.info ? { detail: member.info } : {}),
    ...(helpClass ? { helpClass } : {}),
  };
}
