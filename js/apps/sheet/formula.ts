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

function tokenize(src: any) {
  const toks = [];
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

// ── Parser ─────────────────────────────────────────────────────────────

function parse(src: string | any[]) {
  const text = String(src).startsWith("=") ? src.slice(1) : src;
  const toks = tokenize(text);
  let i = 0;

  const peek = (o = 0) => toks[i + o];
  const eat = (kind: string, value: string | number | boolean) => {
    const t = toks[i];
    if (!t) return null;
    if (t.kind !== kind) return null;
    if (value != null && t.value !== value) return null;
    i++;
    return t;
  };
  const expect = (kind: string, value: string) => {
    const t = eat(kind, value);
    if (!t) throw new SyntaxError("expected " + (value || kind));
    return t;
  };

  function expr() {
    return compare();
  }
  function compare() {
    let left = additive();
    while (
      peek() &&
      peek().kind === "op" &&
      /^(=|<|>|<=|>=|<>)$/.test((peek().value as string))
    ) {
      const op = eat("op").value;
      const right = additive();
      left = { kind: "op", op, left, right };
    }
    return left;
  }
  function additive() {
    let left = mult();
    while (peek() && peek().kind === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = eat("op").value;
      const right = mult();
      left = { kind: "op", op, left, right };
    }
    return left;
  }
  function mult() {
    let left = power();
    while (peek() && peek().kind === "op" && (peek().value === "*" || peek().value === "/")) {
      const op = eat("op").value;
      const right = power();
      left = { kind: "op", op, left, right };
    }
    return left;
  }
  function power() {
    let left = unary();
    while (peek() && peek().kind === "op" && peek().value === "^") {
      eat("op");
      const right = unary();
      left = { kind: "op", op: "^", left, right };
    }
    return left;
  }
  function unary() {
    if (peek() && peek().kind === "op" && (peek().value === "-" || peek().value === "+")) {
      const op = eat("op").value;
      const child = unary();
      return { kind: "unary", op, child };
    }
    return concat();
  }
  function concat() {
    let left = atom();
    while (peek() && peek().kind === "op" && peek().value === "&") {
      eat("op");
      const right = atom();
      left = { kind: "op", op: "&", left, right };
    }
    return left;
  }
  function atom() {
    const t = peek();
    if (!t) throw new SyntaxError("unexpected end");
    if (t.kind === "num") {
      i++;
      return { kind: "num", value: t.value };
    }
    if (t.kind === "str") {
      i++;
      return { kind: "str", value: t.value };
    }
    if (t.kind === "bool") {
      i++;
      return { kind: "bool", value: t.value };
    }
    if (t.kind === "op" && t.value === "(") {
      eat("op");
      const e = expr();
      expect("op", ")");
      return e;
    }
    if (t.kind === "ident") {
      const name = eat("ident").value;
      expect("op", "(");
      const args = [];
      if (!(peek() && peek().kind === "op" && peek().value === ")")) {
        args.push(expr());
        while (peek() && peek().kind === "op" && peek().value === ",") {
          eat("op");
          args.push(expr());
        }
      }
      expect("op", ")");
      return { kind: "call", name, args };
    }
    if (t.kind === "ref") {
      const start = eat("ref").value;
      if (peek() && peek().kind === "op" && peek().value === ":") {
        eat("op");
        const end = expect("ref").value;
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

function dependencies(ast: any) {
  const out = new Set();
  walk(ast);
  return [...out];
  function walk(n: { kind: any; value: string; start: string; end: string; child: any; left: any; right: any; args: any; }) {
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

const ERRORS = new Set(["#REF", "#NAME", "#VALUE", "#DIV/0", "#CIRCULAR", "#NUM"]);

function isError(v: string) {
  return typeof v === "string" && ERRORS.has(v);
}

function toNumber(v: string) {
  if (v == null || v === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isError(v)) return v;
  const n = Number(v);
  return Number.isFinite(n) ? n : "#VALUE";
}

function toBool(v: string | number) {
  if (v == null || v === "") return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  if (isError(v)) return v;
  return String(v).toLowerCase() === "true";
}

function evalNode(n: { kind: any; value: string; start: string; end: string; child: any; op: string; left: any; right: any; name: any; args: any; }, ctx: { lookup: any; }) {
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
      const out = [];
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) out.push(ctx.lookup(cellRef(c, r)));
      }
      return { __range: true, values: out };
    }
    case "unary": {
      const v = evalNode(n.child, ctx);
      if (isError(v)) return v;
      if (n.op === "-") {
        const x = toNumber(v);
        return isError(x) ? x : -x;
      }
      if (n.op === "+") {
        const x = toNumber(v);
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

// Range values flatten to single values when used in scalar context.
function flatten(v: { __range: any; values: any[]; }) {
  if (v && typeof v === "object" && v.__range) return v.values[0] ?? 0;
  return v;
}

function spread(v: { __range: any; values: any; }) {
  if (v && typeof v === "object" && v.__range) return v.values;
  return [v];
}

function applyOp(op: string, l: any, r: any) {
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

function looseEq(a: string | number, b: string | number) {
  if (a == null || a === "") a = 0;
  if (b == null || b === "") b = 0;
  return a === b;
}

const FUNCTIONS = {
  SUM: numericReduce((acc: any, n: any) => acc + n, 0),
  AVG: numericAvg,
  AVERAGE: numericAvg,
  MIN: numericReduce(Math.min, Infinity),
  MAX: numericReduce(Math.max, -Infinity),
  COUNT: countNumeric,
  IF: (args: string | any[], ctx: any) => {
    if (args.length < 2) return "#VALUE";
    const cond = flatten(evalNode(args[0], ctx));
    if (isError(cond)) return cond;
    const branch = toBool(cond) ? args[1] : args[2] || { kind: "bool", value: false };
    return flatten(evalNode(branch, ctx));
  },
  CONCAT: (args: any, ctx: any) => {
    let out = "";
    for (const arg of args) {
      const v = evalNode(arg, ctx);
      if (isError(v)) return v;
      for (const x of spread(v)) out += String(x ?? "");
    }
    return out;
  },
  ABS: singleNumeric(Math.abs),
  ROUND: (args: string | any[], ctx: any) => {
    if (args.length === 0) return "#VALUE";
    const a = toNumber(flatten(evalNode(args[0], ctx)));
    if (isError(a)) return a;
    const digits = args[1] ? toNumber(flatten(evalNode(args[1], ctx))) : 0;
    if (isError(digits)) return digits;
    const f = Math.pow(10, digits);
    return Math.round(a * f) / f;
  },
  NOW: () => Date.now(),
  LEN: (args: string | any[], ctx: any) => {
    if (args.length === 0) return 0;
    const v = flatten(evalNode(args[0], ctx));
    return isError(v) ? v : String(v ?? "").length;
  },
  UPPER: (args: string | any[], ctx: any) => {
    if (args.length === 0) return "";
    const v = flatten(evalNode(args[0], ctx));
    return isError(v) ? v : String(v ?? "").toUpperCase();
  },
  LOWER: (args: string | any[], ctx: any) => {
    if (args.length === 0) return "";
    const v = flatten(evalNode(args[0], ctx));
    return isError(v) ? v : String(v ?? "").toLowerCase();
  },
};

function callFn(name: string | number, args: any, ctx: any) {
  const fn = FUNCTIONS[name];
  if (!fn) return "#NAME";
  return fn(args, ctx);
}

function numericReduce(reducer: { (acc: any, n: any): any; (...values: number[]): number; (...values: number[]): number; (arg0: any, arg1: number): any; }, seed: number) {
  return (args: any, ctx: any) => {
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

function numericAvg(args: any, ctx: any) {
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

function countNumeric(args: any, ctx: any) {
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

function singleNumeric(fn: { (x: number): number; (arg0: any): any; }) {
  return (args: string | any[], ctx: any) => {
    if (args.length === 0) return "#VALUE";
    const v = toNumber(flatten(evalNode(args[0], ctx)));
    return isError(v) ? v : fn(v);
  };
}

// ── Recalc ────────────────────────────────────────────────────────────

function recalc(state: SheetState) {
  const cells = state.cells;
  const formulas = [];
  const parseFailures = new Map();

  for (const ref of Object.keys(cells)) {
    const cell = cells[ref];
    if (cell.f == null) continue;
    try {
      const ast = parse(cell.f);
      const deps = dependencies(ast);
      formulas.push({ ref, ast, deps });
    } catch {
      parseFailures.set(ref, "#VALUE");
    }
  }

  const formulaRefs = new Set(formulas.map((f) => f.ref));
  const remaining = new Map();
  for (const f of formulas) {
    const blocking = f.deps.filter((d) => formulaRefs.has(d) && d !== f.ref);
    remaining.set(f.ref, new Set(blocking));
  }

  const order = [];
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
  for (const ref of remaining.keys()) cells[ref].v = "#CIRCULAR";
  for (const [ref, err] of parseFailures) cells[ref].v = err;

  const lookup = (ref: string | number) => {
    const c = cells[ref];
    if (!c) return 0;
    return c.v;
  };
  const byRef = new Map(formulas.map((f) => [f.ref, f]));
  for (const ref of order) {
    const f = byRef.get(ref);
    let v;
    try {
      v = evalNode(f.ast, { lookup });
    } catch {
      v = "#VALUE";
    }
    if (v && typeof v === "object" && v.__range) v = v.values[0] ?? 0;
    cells[ref].v = v;
  }
}

function evaluate(ast: any, ctx: any) {
  const v = evalNode(ast, ctx);
  if (v && typeof v === "object" && v.__range) return v.values[0] ?? 0;
  return v;
}

export { parse, evaluate, dependencies, recalc };
