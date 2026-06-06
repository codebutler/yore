// Calculator engine — a pure 4-function pocket-calc state machine. NO DOM /
// Solid / storage imports, so it unit-tests cleanly headless (the project's
// "leaf logic is bun-tested" rule). The app (index.tsx) drives it from button
// handlers and mirrors display() into a signal for reactive render.
//
// Standard HP/Casio-style behavior: a `display` register being typed into, a
// pending `op`, and an `acc` (left-hand side). `=` applies the pending op;
// chaining ops (2+3+) applies the previous op before queuing the next. Logic
// ported from branch claude/jolly-sagan-aH8AO (js/apps/calc/index.js).

const MAX_DIGITS = 12;

function fmt(n: number): string {
  if (!isFinite(n)) return "Error";
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e12 || abs < 1e-6) return n.toExponential(6).replace(/\.?0+e/, "e");
  let s = parseFloat(n.toPrecision(12)).toString();
  if (s.length > MAX_DIGITS) s = parseFloat(n.toPrecision(MAX_DIGITS - 1)).toString();
  return s;
}

function apply(a: number, b: number, op: string | null): number {
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return b === 0 ? Infinity : a / b;
  }
  return b;
}

interface CalcState {
  display: string; // the string the display shows / the operand being typed
  acc: number | null; // accumulated left-hand value, or null when fresh
  op: string | null; // pending operator
  justEval: boolean; // last action was `=` — next digit starts fresh
  fresh: boolean; // next digit replaces the display instead of appending
}

export interface Calc {
  input(d: string): void;
  op(o: string): void;
  dot(): void;
  equals(): void;
  clear(): void;
  /** Delete the last typed character (v1 Backspace); a fresh/result display resets to "0". */
  backspace(): void;
  negate(): void;
  percent(): void;
  /** Whether the current display is the active pending operator (for keypad highlight). */
  activeOp(): string | null;
  display(): string;
}

export function createCalc(): Calc {
  const s: CalcState = { display: "0", acc: null, op: null, justEval: false, fresh: true };

  return {
    input(d: string): void {
      if (s.justEval) {
        s.acc = null;
        s.op = null;
        s.justEval = false;
        s.display = d;
        s.fresh = false;
      } else if (s.fresh) {
        s.display = d;
        s.fresh = false;
      } else if (s.display.replace("-", "").replace(".", "").length < MAX_DIGITS) {
        s.display = s.display === "0" ? d : s.display + d;
      }
    },
    op(o: string): void {
      const cur = parseFloat(s.display);
      if (s.acc === null) s.acc = cur;
      else if (!s.fresh) {
        s.acc = apply(s.acc, cur, s.op);
        s.display = fmt(s.acc);
      }
      s.op = o;
      s.fresh = true;
      s.justEval = false;
    },
    dot(): void {
      if (s.justEval || s.fresh) {
        s.display = "0.";
        s.fresh = false;
        s.justEval = false;
      } else if (!s.display.includes(".")) s.display += ".";
    },
    equals(): void {
      if (s.op === null || s.acc === null) return;
      const result = apply(s.acc, parseFloat(s.display), s.op);
      s.display = fmt(result);
      s.acc = result;
      s.op = null;
      s.fresh = true;
      s.justEval = true;
    },
    clear(): void {
      s.display = "0";
      s.acc = null;
      s.op = null;
      s.fresh = true;
      s.justEval = false;
    },
    backspace(): void {
      // Only an operand actively being typed shrinks; a fresh slot or an `=`
      // result (both `fresh`) clears to "0" instead (v1 freshOperand branch).
      if (!s.fresh && s.display.length > 1 && s.display !== "-0") {
        s.display = s.display.slice(0, -1);
        if (s.display === "" || s.display === "-") s.display = "0";
      } else {
        s.display = "0";
        s.fresh = true;
      }
    },
    negate(): void {
      if (s.display === "0") return;
      s.display = s.display.startsWith("-") ? s.display.slice(1) : "-" + s.display;
    },
    percent(): void {
      const cur = parseFloat(s.display);
      const pct = s.acc !== null && s.op ? (s.acc * cur) / 100 : cur / 100;
      s.display = fmt(pct);
      s.fresh = false;
    },
    activeOp(): string | null {
      return !s.justEval && s.fresh ? s.op : null;
    },
    display(): string {
      return s.display;
    },
  };
}
