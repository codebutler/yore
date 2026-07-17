// Sheet formula engine — recursive-descent parser + evaluator over a
// small Excel-flavoured expression language. No external libs; hand-
// rolled to stay inside the project's zero-build posture.
//
// Surface:
//   parse(src)         — tokenize + parse `=…` source → AST. Throws SyntaxError on parse failure.
//   evaluate(ast, ctx) — evaluate AST. ctx = { lookup(ref) → value }.
//   dependencies(ast)  — flat list of cell refs the AST reads (ranges expanded).
//   recalc(state)      — recompute every cell with a `.f` in state.cells; sets `.v` in place.
//
// Errors propagate as string values starting with '#': '#REF', '#NAME',
// '#VALUE', '#DIV/0', '#CIRCULAR'. paintCell in index.js styles cells
// whose value starts with '#' as errors.

import { cellRef, parseRef, SheetState } from "./sheet-model.ts";

// ── Tokenizer ──────────────────────────────────────────────────────────

const TOKEN_RE =
  /\s+|("(?:[^"\\]|\\.)*")|(\$?[A-Za-z]+\$?\d+)|([A-Za-z_][A-Za-z0-9_]*)|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(<=|>=|<>|[=<>+\-*/^(),:&])/g;

type TokenKind = "str" | "ref" | "ident" | "bool" | "num" | "op";
type TokenValue = string | number | boolean;
interface Token {
  kind: TokenKind;
  value: TokenValue;
}

function tokenize(src: string): Token[] {
  const toks: Token[] = [];
  for (const m of String(src).matchAll(TOKEN_RE)) {
    if (m[0].trim() === "") continue;
    if (m[1] != null) {
      const raw = m[1].slice(1, -1).replace(/\\(.)/g, (_, c) => c);
      toks.push({ kind: "str", value: raw });
    } else if (m[2] != null) {
      toks.push({ kind: "ref", value: m[2].toUpperCase() });
    } else if (m[3] != null) {
      const up = m[3].toUpperCase();
      if (up === "TRUE") toks.push({ kind: "bool", value: true });
      else if (up === "FALSE") toks.push({ kind: "bool", value: false });
      else toks.push({ kind: "ident", value: up });
    } else if (m[4] != null) {
      toks.push({ kind: "num", value: Number(m[4]) });
    } else if (m[5] != null) {
      toks.push({ kind: "op", value: m[5] });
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
type AstNode = NumNode | StrNode | BoolNode | RefNode | RangeNode | UnaryNode | OpNode | CallNode;

// ── Parser ─────────────────────────────────────────────────────────────

function parse(src: string): AstNode {
  const text = String(src).startsWith("=") ? src.slice(1) : src;
  const toks = tokenize(text);
  let i = 0;

  const peek = (o = 0): Token | undefined => toks[i + o];
  const eat = (kind: TokenKind, value?: TokenValue): Token | null => {
    const t = toks[i];
    if (!t) return null;
    if (t.kind !== kind) return null;
    if (value != null && t.value !== value) return null;
    i++;
    return t;
  };
  const expect = (kind: TokenKind, value?: TokenValue): Token => {
    const t = eat(kind, value);
    if (!t) throw new SyntaxError("expected " + (value || kind));
    return t;
  };

  function expr(): AstNode {
    return compare();
  }
  function compare(): AstNode {
    let left = additive();
    while (peek() && peek()?.kind === "op" && /^(=|<|>|<=|>=|<>)$/.test(String(peek()?.value))) {
      const op = String(eat("op")!.value);
      const right = additive();
      left = { kind: "op", op, left, right };
    }
    return left;
  }
  function additive(): AstNode {
    let left = mult();
    while (peek() && peek()?.kind === "op" && (peek()?.value === "+" || peek()?.value === "-")) {
      const op = String(eat("op")!.value);
      const right = mult();
      left = { kind: "op", op, left, right };
    }
    return left;
  }
  function mult(): AstNode {
    let left = power();
    while (peek() && peek()?.kind === "op" && (peek()?.value === "*" || peek()?.value === "/")) {
      const op = String(eat("op")!.value);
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
      const op = String(eat("op")!.value);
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
    if (t.kind === "op" && t.value === "(") {
      eat("op");
      const e = expr();
      expect("op", ")");
      return e;
    }
    if (t.kind === "ident") {
      const name = String(eat("ident")!.value);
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
      const start = String(eat("ref")!.value);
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

// ── Dependency extraction ──────────────────────────────────────────────

function dependencies(ast: AstNode): string[] {
  const out = new Set<string>();
  walk(ast);
  return [...out];
  function walk(n: AstNode): void {
    if (!n) return;
    switch (n.kind) {
      case "num":
      case "str":
      case "bool":
        return;
      case "ref": {
        out.add(n.value.replace(/\$/g, ""));
        return;
      }
      case "range": {
        const a = parseRef(n.start.replace(/\$/g, ""));
        const b = parseRef(n.end.replace(/\$/g, ""));
        if (!a || !b) return;
        const c0 = Math.min(a.col, b.col),
          c1 = Math.max(a.col, b.col);
        const r0 = Math.min(a.row, b.row),
          r1 = Math.max(a.row, b.row);
        for (let r = r0; r <= r1; r++) {
          for (let c = c0; c <= c1; c++) out.add(cellRef(c, r));
        }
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
  values: CellValue[];
}
type EvalResult = CellValue | RangeValue;
interface EvalCtx {
  lookup(ref: string): CellValue;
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
    case "ref": {
      const ref = n.value.replace(/\$/g, "");
      return ctx.lookup(ref);
    }
    case "range": {
      const a = parseRef(n.start.replace(/\$/g, ""));
      const b = parseRef(n.end.replace(/\$/g, ""));
      if (!a || !b) return "#REF";
      const c0 = Math.min(a.col, b.col),
        c1 = Math.max(a.col, b.col);
      const r0 = Math.min(a.row, b.row),
        r1 = Math.max(a.row, b.row);
      const out: CellValue[] = [];
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) out.push(ctx.lookup(cellRef(c, r)));
      }
      return { __range: true, values: out };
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
        return isError(x) ? x : +x;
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

function isRangeValue(v: EvalResult): v is RangeValue {
  return v != null && typeof v === "object" && v.__range === true;
}

// Range values flatten to single values when used in scalar context.
function flatten(v: EvalResult): CellValue {
  if (isRangeValue(v)) return v.values[0] ?? 0;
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
    const cond = flatten(evalNode(args[0]!, ctx));
    if (isError(cond)) return cond;
    const branch = toBool(cond)
      ? args[1]!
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
    const a = toNumber(flatten(evalNode(args[0]!, ctx)));
    if (isError(a)) return a;
    const digits = args[1] ? toNumber(flatten(evalNode(args[1], ctx))) : 0;
    if (isError(digits)) return digits;
    const f = Math.pow(10, digits);
    return Math.round(a * f) / f;
  },
  NOW: () => Date.now(),
  LEN: (args: AstNode[], ctx: EvalCtx) => {
    if (args.length === 0) return 0;
    const v = flatten(evalNode(args[0]!, ctx));
    return isError(v) ? v : String(v ?? "").length;
  },
  UPPER: (args: AstNode[], ctx: EvalCtx) => {
    if (args.length === 0) return "";
    const v = flatten(evalNode(args[0]!, ctx));
    return isError(v) ? v : String(v ?? "").toUpperCase();
  },
  LOWER: (args: AstNode[], ctx: EvalCtx) => {
    if (args.length === 0) return "";
    const v = flatten(evalNode(args[0]!, ctx));
    return isError(v) ? v : String(v ?? "").toLowerCase();
  },
};

function callFn(name: string, args: AstNode[], ctx: EvalCtx): CellValue {
  const fn = FUNCTIONS[name];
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
    const v = toNumber(flatten(evalNode(args[0]!, ctx)));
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

  for (const ref of Object.keys(cells)) {
    const cell = cells[ref];
    if (!cell || cell.f == null) continue;
    try {
      const ast = parse(cell.f);
      const deps = dependencies(ast);
      formulas.push({ ref, ast, deps });
    } catch {
      parseFailures.set(ref, "#VALUE");
    }
  }

  const formulaRefs = new Set(formulas.map((f) => f.ref));
  const remaining = new Map<string, Set<string>>();
  for (const f of formulas) {
    const blocking = f.deps.filter((d) => formulaRefs.has(d) && d !== f.ref);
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
    const cell = cells[ref];
    if (cell) cell.v = "#CIRCULAR";
  }
  for (const [ref, err] of parseFailures) {
    const cell = cells[ref];
    if (cell) cell.v = err;
  }

  const lookup = (ref: string): CellValue => {
    const c = cells[ref];
    if (!c) return 0;
    return c.v;
  };
  const byRef = new Map(formulas.map((f) => [f.ref, f]));
  for (const ref of order) {
    const f = byRef.get(ref);
    if (!f) continue;
    let v: EvalResult;
    try {
      v = evalNode(f.ast, { lookup });
    } catch {
      v = "#VALUE";
    }
    const cell = cells[ref];
    if (!cell) continue;
    cell.v = flatten(v);
  }
}

function evaluate(ast: AstNode, ctx: EvalCtx): CellValue {
  const v = evalNode(ast, ctx);
  return flatten(v);
}

export { parse, evaluate, dependencies, recalc };
