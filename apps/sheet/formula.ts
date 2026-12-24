// Sheet formula engine — recursive-descent parser + evaluator over a
// small Excel-flavoured expression language. No external libs; hand-
// rolled to stay inside the project's zero-build posture.
//
// Surface:
//   parse(src)         — tokenize + parse `=…` source → AST. Throws SyntaxError on parse failure.
//   evaluate(ast, ctx) — evaluate AST. ctx = { lookup(ref) → value }.
//   dependencies(ast)  — flat list of cell refs the AST reads (ranges expanded).
//   recalc(state)      — recompute every cell with a `.f` in state.cells; sets `.v` in place.
//   shiftFormulaRefs   — rewrite a formula's references for an inserted/deleted row or column.
//
// Errors propagate as string values starting with '#': '#REF', '#NAME',
// '#VALUE', '#DIV/0', '#CIRCULAR'. paintCell in index.js styles cells
// whose value starts with '#' as errors.

import {
  cellRef,
  colLetter,
  letterCol,
  MOST_COLS,
  MOST_ROWS,
  parseRef,
  SheetState,
} from "./sheet-model.ts";
import { itemAt } from "../../sdk/std/array.ts";
import { propertyAt } from "../../sdk/std/record.ts";

// Imported and JavaScript-provided formula fields historically use String
// coercion. Keep each original conversion at its parser/editing boundary.
function normalizeFormulaSource(source: unknown): string {
  return String(source);
}

// ── Tokenizer ──────────────────────────────────────────────────────────

// `#REF!` is what a reference to a deleted row/column becomes
// (shiftFormulaRefs); it parses as a literal that evaluates to "#REF".
const TOKEN_RE =
  /\s+|("(?:[^"\\]|\\.)*")|(\$?[A-Za-z]+\$?\d+)|([A-Za-z_][A-Za-z0-9_]*)|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(<=|>=|<>|[=<>+\-*/^(),:&])|(#REF!)/gi;

type TokenKind = "str" | "ref" | "ident" | "bool" | "num" | "op" | "err";
type TokenValue = string | number | boolean;
interface Token {
  kind: TokenKind;
  value: TokenValue;
}

function tokenize(src: string): Token[] {
  const toks: Token[] = [];
  for (const m of normalizeFormulaSource(src).matchAll(TOKEN_RE)) {
    if (m[0].trim() === "") continue;
    const str = itemAt(m, 1);
    const ref = itemAt(m, 2);
    const ident = itemAt(m, 3);
    const num = itemAt(m, 4);
    const op = itemAt(m, 5);
    const err = itemAt(m, 6);

    if (str != null) {
      const raw = str.slice(1, -1).replace(/\\(.)/g, (_: string, c: string) => c);
      toks.push({ kind: "str", value: raw });
    } else if (ref != null) {
      toks.push({ kind: "ref", value: ref.toUpperCase() });
    } else if (ident != null) {
      const up = ident.toUpperCase();
      if (up === "TRUE") toks.push({ kind: "bool", value: true });
      else if (up === "FALSE") toks.push({ kind: "bool", value: false });
      else toks.push({ kind: "ident", value: up });
    } else if (num != null) {
      toks.push({ kind: "num", value: Number(num) });
    } else if (op != null) {
      toks.push({ kind: "op", value: op });
    } else if (err != null) {
      toks.push({ kind: "err", value: "#REF" });
    }
  }
  return toks;
}

// ── AST ────────────────────────────────────────────────────────────────

interface NumNode {
  kind: "num";
  value: number;
}
interface StrNode {
  kind: "str";
  value: string;
}
interface BoolNode {
  kind: "bool";
  value: boolean;
}
interface ErrNode {
  kind: "err";
  value: string;
}
interface RefNode {
  kind: "ref";
  value: string;
}
interface RangeNode {
  kind: "range";
  start: string;
  end: string;
}
interface UnaryNode {
  kind: "unary";
  op: string;
  child: AstNode;
}
interface OpNode {
  kind: "op";
  op: string;
  left: AstNode;
  right: AstNode;
}
interface CallNode {
  kind: "call";
  name: string;
  args: AstNode[];
}
type AstNode =
  | NumNode
  | StrNode
  | BoolNode
  | ErrNode
  | RefNode
  | RangeNode
  | UnaryNode
  | OpNode
  | CallNode;

// ── Parser ─────────────────────────────────────────────────────────────

function parse(src: string): AstNode {
  const text = normalizeFormulaSource(src).startsWith("=") ? src.slice(1) : src;
  const toks = tokenize(text);
  let i = 0;

  const peek = (o = 0): Token | undefined => toks[i + o];
  const eat = (kind: TokenKind, value?: TokenValue): Token | null => {
    const t = itemAt(toks, i);
    if (!t) return null;
    if (t.kind !== kind) return null;
    if (value != null && t.value !== value) return null;
    i++;
    return t;
  };
  const expect = (kind: TokenKind, value?: TokenValue): Token => {
    const t = eat(kind, value);
    if (!t) throw new SyntaxError("expected " + String(value || kind));
    return t;
  };

  function expr(): AstNode {
    return compare();
  }
  function compare(): AstNode {
    let left = additive();
    while (peek() && peek()?.kind === "op" && /^(=|<|>|<=|>=|<>)$/.test(String(peek()?.value))) {
      const op = String(expect("op").value);
      const right = additive();
      left = { kind: "op", op, left, right };
    }
    return left;
  }
  function additive(): AstNode {
    let left = mult();
    while (peek() && peek()?.kind === "op" && (peek()?.value === "+" || peek()?.value === "-")) {
      const op = String(expect("op").value);
      const right = mult();
      left = { kind: "op", op, left, right };
    }
    return left;
  }
  function mult(): AstNode {
    let left = power();
    while (peek() && peek()?.kind === "op" && (peek()?.value === "*" || peek()?.value === "/")) {
      const op = String(expect("op").value);
      const right = power();
      left = { kind: "op", op, left, right };
    }
    return left;
  }
  function power(): AstNode {
    let left = unary();
    while (peek() && peek()?.kind === "op" && peek()?.value === "^") {
      eat("op");
      const right = unary();
      left = { kind: "op", op: "^", left, right };
    }
    return left;
  }
  function unary(): AstNode {
    if (peek() && peek()?.kind === "op" && (peek()?.value === "-" || peek()?.value === "+")) {
      const op = String(expect("op").value);
      const child = unary();
      return { kind: "unary", op, child };
    }
    return concat();
  }
  function concat(): AstNode {
    let left = atom();
    while (peek() && peek()?.kind === "op" && peek()?.value === "&") {
      eat("op");
      const right = atom();
      left = { kind: "op", op: "&", left, right };
    }
    return left;
  }
  function atom(): AstNode {
    const t = peek();
    if (!t) throw new SyntaxError("unexpected end");
    if (t.kind === "num") {
      i++;
      return { kind: "num", value: t.value as number };
    }
    if (t.kind === "str") {
      i++;
      return { kind: "str", value: t.value as string };
    }
    if (t.kind === "bool") {
      i++;
      return { kind: "bool", value: t.value as boolean };
    }
    if (t.kind === "err") {
      i++;
      return { kind: "err", value: t.value as string };
    }
    if (t.kind === "op" && t.value === "(") {
      eat("op");
      const e = expr();
      expect("op", ")");
      return e;
    }
    if (t.kind === "ident") {
      const name = String(expect("ident").value);
      expect("op", "(");
      const args: AstNode[] = [];
      if (!(peek() && peek()?.kind === "op" && peek()?.value === ")")) {
        args.push(expr());
        while (peek() && peek()?.kind === "op" && peek()?.value === ",") {
          eat("op");
          args.push(expr());
        }
      }
      expect("op", ")");
      return { kind: "call", name, args };
    }
    if (t.kind === "ref") {
      const start = String(expect("ref").value);
      if (peek() && peek()?.kind === "op" && peek()?.value === ":") {
        eat("op");
        const end = String(expect("ref").value);
        return { kind: "range", start, end };
      }
      return { kind: "ref", value: start };
    }
    throw new SyntaxError("unexpected token: " + JSON.stringify(t));
  }

  const ast = expr();
  if (i < toks.length) throw new SyntaxError("trailing input");
  return ast;
}

// ── Ranges ─────────────────────────────────────────────────────────────

interface CellRange {
  readonly c0: number;
  readonly c1: number;
  readonly r0: number;
  readonly r1: number;
}

/** Where a reference points, or null when no sheet has a cell there. */
function placeOf(token: string): { col: number; row: number } | null {
  const at = parseRef(token);
  return at && at.col <= MOST_COLS && at.row <= MOST_ROWS ? at : null;
}

function rangeOf({ start, end }: RangeNode): CellRange | null {
  const [a, b] = [placeOf(start), placeOf(end)];
  return (
    a &&
    b && {
      c0: Math.min(a.col, b.col),
      c1: Math.max(a.col, b.col),
      r0: Math.min(a.row, b.row),
      r1: Math.max(a.row, b.row),
    }
  );
}

/** Finds the cells with something in them that a range covers, row by row. A
 *  range can be much larger than what is in the sheet, so it is walked only
 *  when it is the smaller of the two. */
function cellFinder(cells: SheetState["cells"]): (range: CellRange) => string[] {
  const refs = Object.keys(cells);
  let placed: { ref: string; col: number; row: number }[] | null = null;
  return ({ c0, c1, r0, r1 }) => {
    if ((c1 - c0 + 1) * (r1 - r0 + 1) <= refs.length) {
      const found: string[] = [];
      for (let row = r0; row <= r1; row++)
        for (let col = c0; col <= c1; col++) {
          const ref = cellRef(col, row);
          if (propertyAt(cells, ref)) found.push(ref);
        }
      return found;
    }
    placed ??= refs
      .flatMap((ref) => {
        const at = placeOf(ref);
        return at && cells[ref] && cellRef(at.col, at.row) === ref ? [{ ref, ...at }] : [];
      })
      .sort((a, b) => a.row - b.row || a.col - b.col);
    return placed
      .filter(({ col, row }) => col >= c0 && col <= c1 && row >= r0 && row <= r1)
      .map(({ ref }) => ref);
  };
}

// ── Dependency extraction ──────────────────────────────────────────────

function dependencies(ast: AstNode, cellsIn: EvalCtx["cellsIn"]): string[] {
  const out = new Set<string>();
  walk(ast);
  return [...out];
  function walk(n: AstNode | null | undefined): void {
    if (!n) return;
    switch (n.kind) {
      case "num":
      case "str":
      case "bool":
      case "err":
        return;
      case "ref": {
        out.add(n.value.replace(/\$/g, ""));
        return;
      }
      case "range": {
        const range = rangeOf(n);
        if (range) for (const ref of cellsIn(range)) out.add(ref);
        return;
      }
      case "unary":
        walk(n.child);
        return;
      case "op":
        walk(n.left);
        walk(n.right);
        return;
      case "call":
        for (const a of n.args) walk(a);
        return;
    }
  }
}

// ── Evaluator ──────────────────────────────────────────────────────────

// Scalar cell/expression value. Error codes are plain strings from this set
// (checked at runtime via isError) — statically indistinguishable from an
// ordinary string value, which is inherent to the original design.
type CellValue = string | number | boolean | null | undefined;
interface RangeValue {
  __range: true;
  /** What its first cell has: the range as a single value. */
  first: CellValue;
  /** What is in it, without its empty cells. */
  values: CellValue[];
}
type EvalResult = CellValue | RangeValue;
interface EvalCtx {
  lookup(ref: string): CellValue;
  cellsIn(range: CellRange): string[];
}

const ERRORS = new Set(["#REF", "#NAME", "#VALUE", "#DIV/0", "#CIRCULAR", "#NUM"]);

function isError(v: unknown): v is string {
  return typeof v === "string" && ERRORS.has(v);
}

function toNumber(v: CellValue): number | string {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isError(v)) return v;
  const n = Number(v);
  return Number.isFinite(n) ? n : "#VALUE";
}

function toBool(v: CellValue): boolean | string {
  if (v == null || v === "") return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (isError(v)) return v;
  return String(v).toLowerCase() === "true";
}

function evalNode(n: AstNode, ctx: EvalCtx): EvalResult {
  switch (n.kind) {
    case "num":
      return n.value;
    case "str":
      return n.value;
    case "bool":
      return n.value;
    case "err":
      return n.value;
    case "ref": {
      const ref = n.value.replace(/\$/g, "");
      return placeOf(ref) ? ctx.lookup(ref) : "#REF";
    }
    case "range": {
      const range = rangeOf(n);
      if (!range) return "#REF";
      return {
        __range: true,
        first: ctx.lookup(cellRef(range.c0, range.r0)),
        values: ctx.cellsIn(range).map((ref) => ctx.lookup(ref)),
      };
    }
    case "unary": {
      const v = evalNode(n.child, ctx);
      if (isError(v)) return v;
      if (n.op === "-") {
        const x = toNumber(v as CellValue);
        return isError(x) ? x : -x;
      }
      if (n.op === "+") {
        const x = toNumber(v as CellValue);
        return x;
      }
      return "#VALUE";
    }
    case "op": {
      const l = evalNode(n.left, ctx);
      const r = evalNode(n.right, ctx);
      return applyOp(n.op, flatten(l), flatten(r));
    }
    case "call":
      return callFn(n.name, n.args, ctx);
  }
  return "#VALUE";
}

function isRangeValue(v: unknown): v is RangeValue {
  return v !== null && typeof v === "object" && "__range" in v && v.__range === true;
}

// Range values flatten to single values when used in scalar context.
function flatten(v: EvalResult): CellValue {
  if (isRangeValue(v)) return v.first ?? 0;
  return v;
}

function spread(v: EvalResult): CellValue[] {
  if (isRangeValue(v)) return v.values;
  return [v];
}

function applyOp(op: string, l: CellValue, r: CellValue): CellValue {
  if (isError(l)) return l;
  if (isError(r)) return r;
  if (op === "&") return String(l ?? "") + String(r ?? "");
  if (op === "=") return looseEq(l, r);
  if (op === "<>") return !looseEq(l, r);
  const a = toNumber(l),
    b = toNumber(r);
  if (isError(a)) return a;
  if (isError(b)) return b;
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return b === 0 ? "#DIV/0" : a / b;
    case "^":
      return Math.pow(a, b);
    case "<":
      return a < b;
    case ">":
      return a > b;
    case "<=":
      return a <= b;
    case ">=":
      return a >= b;
  }
  return "#VALUE";
}

function looseEq(a: CellValue, b: CellValue): boolean {
  const av = a == null || a === "" ? 0 : a;
  const bv = b == null || b === "" ? 0 : b;
  return av === bv;
}

type FormulaFn = (args: AstNode[], ctx: EvalCtx) => CellValue;

const FUNCTIONS: Record<string, FormulaFn> = {
  SUM: numericReduce((acc: number, n: number) => acc + n, 0),
  AVG: numericAvg,
  AVERAGE: numericAvg,
  MIN: numericReduce(Math.min, Infinity),
  MAX: numericReduce(Math.max, -Infinity),
  COUNT: countNumeric,
  IF: (args: AstNode[], ctx: EvalCtx) => {
    if (args.length < 2) return "#VALUE";
    const cond = flatten(evalNode(requiredAt(args, 0, "IF condition"), ctx));
    if (isError(cond)) return cond;
    const branch = toBool(cond)
      ? requiredAt(args, 1, "IF true branch")
      : (args[2] ?? ({ kind: "bool", value: false } as BoolNode));
    return flatten(evalNode(branch, ctx));
  },
  CONCAT: (args: AstNode[], ctx: EvalCtx) => {
    let out = "";
    for (const arg of args) {
      const v = evalNode(arg, ctx);
      if (isError(v)) return v;
      for (const x of spread(v)) out += String(x ?? "");
    }
    return out;
  },
  ABS: singleNumeric(Math.abs),
  ROUND: (args: AstNode[], ctx: EvalCtx) => {
    if (args.length === 0) return "#VALUE";
    const a = toNumber(flatten(evalNode(requiredAt(args, 0, "ROUND value"), ctx)));
    if (isError(a)) return a;
    const digits = args[1] ? toNumber(flatten(evalNode(args[1], ctx))) : 0;
    if (isError(digits)) return digits;
    const f = Math.pow(10, digits);
    return Math.round(a * f) / f;
  },
  NOW: () => Date.now(),
  LEN: (args: AstNode[], ctx: EvalCtx) => {
    if (args.length === 0) return 0;
    const v = flatten(evalNode(requiredAt(args, 0, "LEN value"), ctx));
    return isError(v) ? v : String(v ?? "").length;
  },
  UPPER: (args: AstNode[], ctx: EvalCtx) => {
    if (args.length === 0) return "";
    const v = flatten(evalNode(requiredAt(args, 0, "UPPER value"), ctx));
    return isError(v) ? v : String(v ?? "").toUpperCase();
  },
  LOWER: (args: AstNode[], ctx: EvalCtx) => {
    if (args.length === 0) return "";
    const v = flatten(evalNode(requiredAt(args, 0, "LOWER value"), ctx));
    return isError(v) ? v : String(v ?? "").toLowerCase();
  },
};

function callFn(name: string, args: AstNode[], ctx: EvalCtx): CellValue {
  const fn = propertyAt(FUNCTIONS, name);
  if (!fn) return "#NAME";
  return fn(args, ctx);
}

function numericReduce(reducer: (acc: number, n: number) => number, seed: number): FormulaFn {
  return (args: AstNode[], ctx: EvalCtx) => {
    let acc = seed;
    for (const arg of args) {
      const v = evalNode(arg, ctx);
      if (isError(v)) return v;
      for (const x of spread(v)) {
        if (x == null || x === "" || typeof x === "boolean") continue;
        const n = typeof x === "number" ? x : Number(x);
        if (!Number.isFinite(n)) continue;
        acc = reducer(acc, n);
      }
    }
    return Number.isFinite(acc) ? acc : 0;
  };
}

function numericAvg(args: AstNode[], ctx: EvalCtx): CellValue {
  let total = 0,
    count = 0;
  for (const arg of args) {
    const v = evalNode(arg, ctx);
    if (isError(v)) return v;
    for (const x of spread(v)) {
      if (x == null || x === "" || typeof x === "boolean") continue;
      const n = typeof x === "number" ? x : Number(x);
      if (!Number.isFinite(n)) continue;
      total += n;
      count++;
    }
  }
  return count === 0 ? "#DIV/0" : total / count;
}

function countNumeric(args: AstNode[], ctx: EvalCtx): CellValue {
  let count = 0;
  for (const arg of args) {
    const v = evalNode(arg, ctx);
    if (isError(v)) return v;
    for (const x of spread(v)) {
      if (typeof x === "number" && Number.isFinite(x)) count++;
    }
  }
  return count;
}

function singleNumeric(fn: (x: number) => number): FormulaFn {
  return (args: AstNode[], ctx: EvalCtx) => {
    if (args.length === 0) return "#VALUE";
    const v = toNumber(flatten(evalNode(requiredAt(args, 0, "numeric argument"), ctx)));
    return isError(v) ? v : fn(v);
  };
}

// ── Recalc ────────────────────────────────────────────────────────────

interface FormulaEntry {
  ref: string;
  ast: AstNode;
  deps: string[];
}

function recalc(state: SheetState): void {
  const cells = state.cells;
  const formulas: FormulaEntry[] = [];
  const parseFailures = new Map<string, string>();
  const cellsIn = cellFinder(cells);

  for (const ref of Object.keys(cells)) {
    const cell = propertyAt(cells, ref);
    if (!cell || cell.f == null) continue;
    try {
      const ast = parse(cell.f);
      const deps = dependencies(ast, cellsIn);
      formulas.push({ ref, ast, deps });
    } catch {
      parseFailures.set(ref, "#VALUE");
    }
  }

  const formulaRefs = new Set(formulas.map((f) => f.ref));
  const remaining = new Map<string, Set<string>>();
  for (const f of formulas) {
    // One that reads itself waits for itself, so it is circular like any other.
    const blocking = f.deps.filter((d) => formulaRefs.has(d));
    remaining.set(f.ref, new Set(blocking));
  }

  const order: string[] = [];
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const [ref, blockers] of remaining) {
      if (blockers.size === 0) {
        order.push(ref);
        remaining.delete(ref);
        for (const others of remaining.values()) others.delete(ref);
        progressed = true;
      }
    }
  }
  for (const ref of remaining.keys()) {
    const cell = propertyAt(cells, ref);
    if (cell) cell.v = "#CIRCULAR";
  }
  for (const [ref, err] of parseFailures) {
    const cell = propertyAt(cells, ref);
    if (cell) cell.v = err;
  }

  const lookup = (ref: string): CellValue => {
    const c = propertyAt(cells, ref);
    if (!c) return 0;
    return c.v;
  };
  const byRef = new Map(formulas.map((f) => [f.ref, f]));
  for (const ref of order) {
    const f = byRef.get(ref);
    if (!f) continue;
    let v: EvalResult;
    try {
      v = evalNode(f.ast, { lookup, cellsIn });
    } catch {
      v = "#VALUE";
    }
    const cell = propertyAt(cells, ref);
    if (!cell) continue;
    cell.v = flatten(v);
  }
}

// ── Structural reference shifting ─────────────────────────────────────

/** One inserted or deleted band of rows/columns. `at` is the first 1-based
 *  row/column of the band; `count` is how many. */
export interface RefShift {
  readonly axis: "row" | "col";
  readonly kind: "insert" | "delete";
  readonly at: number;
  readonly count: number;
}

const REF_PARTS_RE = /^(\$?)([A-Za-z]+)(\$?)(\d+)$/;

function requiredAt<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${String(index)} is out of range`);
  return value;
}

function requiredCapture(match: RegExpExecArray, index: number, label: string): string {
  const capture = match[index];
  if (capture === undefined) throw new Error(`Missing ${label} capture`);
  return capture;
}

/** Where coordinate `n` on the shifted axis lands, or null when a delete
 *  removes it. Inserting moves everything at or after `at` along; deleting
 *  closes the gap. */
function shiftIndex(n: number, shift: RefShift): number | null {
  if (shift.kind === "insert") return n >= shift.at ? n + shift.count : n;
  const last = shift.at + shift.count - 1;
  if (n < shift.at) return n;
  if (n > last) return n - shift.count;
  return null;
}

function referenceParts(token: string): RegExpExecArray {
  const parts = REF_PARTS_RE.exec(token);
  if (!parts) throw new SyntaxError(`invalid cell reference: ${token}`);
  return parts;
}

function rewriteRef(token: string, axisValue: number): string {
  const m = referenceParts(token);
  return `${requiredCapture(m, 1, "column marker")}${requiredCapture(m, 2, "column")}${requiredCapture(m, 3, "row marker")}${String(axisValue)}`;
}

function refAxisValue(token: string, axis: RefShift["axis"]): number {
  const m = referenceParts(token);
  return axis === "row"
    ? Number(requiredCapture(m, 4, "row"))
    : letterCol(requiredCapture(m, 2, "column").toUpperCase());
}

function withAxisValue(token: string, axis: RefShift["axis"], value: number): string {
  if (axis === "row") return rewriteRef(token, value);
  const m = referenceParts(token);
  return `${requiredCapture(m, 1, "column marker")}${colLetter(value)}${requiredCapture(m, 3, "row marker")}${requiredCapture(m, 4, "row")}`;
}

/** Rewrite formula source `src` for an inserted or deleted band of rows or
 *  columns, the way a spreadsheet does: references past the band move with
 *  their cells, a reference INTO a deleted band becomes `#REF!`, and a range
 *  grows on insert and shrinks on delete (it becomes `#REF!` only when the
 *  whole range is deleted). `$` markers are kept but do not pin — a
 *  structural edit moves absolute references too. Everything that is not a
 *  reference (strings, names, spacing) is left byte-for-byte. */
export function shiftFormulaRefs(src: string, shift: RefShift): string {
  const toks = [...normalizeFormulaSource(src).matchAll(TOKEN_RE)].map((m) => ({
    text: m[0],
    start: m.index,
    ref: itemAt(m, 2) != null && placeOf(m[0]) !== null,
    colon: m[5] === ":",
    blank: m[0].trim() === "",
  }));
  const edits: { start: number; end: number; text: string }[] = [];
  const next = (i: number): number => {
    let j = i + 1;
    while (j < toks.length && requiredAt(toks, j, "Formula token").blank) j++;
    return j;
  };
  for (let i = 0; i < toks.length; i++) {
    const t = requiredAt(toks, i, "Formula token");
    if (!t.ref) continue;
    const colonAt = next(i);
    const endAt = next(colonAt);
    if (toks[colonAt]?.colon && toks[endAt]?.ref) {
      const e = requiredAt(toks, endAt, "Range endpoint");
      const a = refAxisValue(t.text, shift.axis);
      const b = refAxisValue(e.text, shift.axis);
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      let nlo: number | null;
      let nhi: number | null;
      if (shift.kind === "insert") {
        nlo = shiftIndex(lo, shift);
        nhi = shiftIndex(hi, shift);
      } else {
        const last = shift.at + shift.count - 1;
        if (lo >= shift.at && hi <= last) nlo = nhi = null;
        else {
          nlo = lo < shift.at ? lo : lo > last ? lo - shift.count : shift.at;
          nhi = hi > last ? hi - shift.count : hi < shift.at ? hi : shift.at - 1;
        }
      }
      const end = e.start + e.text.length;
      if (nlo == null || nhi == null) edits.push({ start: t.start, end, text: "#REF!" });
      else {
        // Keep the written order: a reversed range (B5:B1) stays reversed.
        const [na, nb]: [number, number] = a <= b ? [nlo, nhi] : [nhi, nlo];
        edits.push({
          start: t.start,
          end: t.start + t.text.length,
          text: withAxisValue(t.text, shift.axis, na),
        });
        edits.push({ start: e.start, end, text: withAxisValue(e.text, shift.axis, nb) });
      }
      i = endAt;
      continue;
    }
    const moved = shiftIndex(refAxisValue(t.text, shift.axis), shift);
    edits.push({
      start: t.start,
      end: t.start + t.text.length,
      text: moved == null ? "#REF!" : withAxisValue(t.text, shift.axis, moved),
    });
  }
  let out = normalizeFormulaSource(src);
  for (const edit of edits.reverse())
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

/** A reference in a formula, as it was written. */
export interface FormulaRef {
  readonly colMark: string;
  readonly col: number;
  readonly rowMark: string;
  readonly row: number;
  readonly isLower: boolean;
}

/** A formula's source in order: its references, and the text between them. */
export function formulaPieces(src: string): (string | FormulaRef)[] {
  const pieces: (string | FormulaRef)[] = [];
  let end = 0;
  for (const match of src.matchAll(TOKEN_RE)) {
    const token = itemAt(match, 2);
    if (token == null) continue;
    const [, colMark = "", letters = "", rowMark = ""] = referenceParts(token);
    const at = placeOf(token);
    // No sheet has a cell there: it is text like any other.
    if (!at) continue;
    if (match.index > end) pieces.push(src.slice(end, match.index));
    pieces.push({
      colMark,
      col: at.col,
      rowMark,
      row: at.row,
      isLower: letters === letters.toLowerCase(),
    });
    end = match.index + token.length;
  }
  if (end < src.length) pieces.push(src.slice(end));
  return pieces;
}

export { parse, recalc };
