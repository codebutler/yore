// engine.ts — calc's arithmetic state machine + keypad layout + dispatch, with
// no view code. Kept dependency-light (only sdk/std/signal.ts's signal) so
// it stays importable headless for bun tests and for scripting.ts.

import { signal } from "../../sdk/std/signal.ts";

export type Op = "+" | "-" | "*" | "/";
const MAX = 12;

function fmt(n: number): string {
  if (!Number.isFinite(n)) return "Error";
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e12 || abs < 1e-6) return n.toExponential(6).replace(/\.?0+e/, "e");
  let s = parseFloat(n.toPrecision(12)).toString();
  if (s.length > MAX) s = parseFloat(n.toPrecision(MAX - 1)).toString();
  return s;
}
function applyOp(a: number, b: number, op: Op): number {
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
}

export class Engine {
  readonly display = signal("0");
  readonly pending = signal<Op | null>(null);
  private acc: number | null = null;
  private op: Op | null = null;
  private fresh = true;
  private evaluated = false;

  private cur(): number {
    return parseFloat(this.display.get());
  }
  private syncPending(): void {
    this.pending.set(this.evaluated ? null : this.op);
  }

  digit(d: string): void {
    if (this.evaluated) {
      this.acc = null;
      this.op = null;
    }
    if (this.fresh || this.evaluated) {
      this.display.set(d);
    } else {
      const cur = this.display.get();
      if (cur.replace("-", "").replace(".", "").length < MAX) {
        this.display.set(cur === "0" ? d : cur + d);
      }
    }
    this.fresh = false;
    this.evaluated = false;
    this.syncPending();
  }
  dot(): void {
    if (this.evaluated || this.fresh) {
      this.display.set("0.");
      this.fresh = false;
      this.evaluated = false;
    } else if (!this.display.get().includes(".")) {
      this.display.set(this.display.get() + ".");
    }
    this.syncPending();
  }
  setOp(op: Op): void {
    const cur = this.cur();
    if (this.acc === null) {
      this.acc = cur;
    } else if (!this.fresh && this.op !== null) {
      this.acc = applyOp(this.acc, cur, this.op);
      this.display.set(fmt(this.acc));
    }
    this.op = op;
    this.fresh = true;
    this.evaluated = false;
    this.syncPending();
  }
  equals(): void {
    if (this.op === null || this.acc === null) return;
    const r = applyOp(this.acc, this.cur(), this.op);
    this.display.set(fmt(r));
    this.acc = r;
    this.op = null;
    this.fresh = true;
    this.evaluated = true;
    this.syncPending();
  }
  clear(): void {
    this.acc = null;
    this.op = null;
    this.fresh = true;
    this.evaluated = false;
    this.display.set("0");
    this.syncPending();
  }
  negate(): void {
    const d = this.display.get();
    if (d !== "0") this.display.set(d.startsWith("-") ? d.slice(1) : "-" + d);
  }
  percent(): void {
    this.display.set(fmt(this.cur() / 100));
    this.fresh = false;
  }
}

export interface Key {
  label: string;
  run: (e: Engine) => void;
  // Keyboard inputs (lowercased e.key) and script-verb aliases that trigger
  // this action, in addition to clicking the button.
  keys?: string[];
  op?: Op;
  span?: number;
}
export const LAYOUT: Key[] = [
  {
    label: "C",
    keys: ["c", "clear", "escape", "delete"],
    run: (e) => {
      e.clear();
    },
  },
  {
    label: "±",
    keys: ["±", "negate"],
    run: (e) => {
      e.negate();
    },
  },
  {
    label: "%",
    keys: ["%", "percent"],
    run: (e) => {
      e.percent();
    },
  },
  {
    label: "÷",
    keys: ["/"],
    op: "/",
    run: (e) => {
      e.setOp("/");
    },
  },
  {
    label: "7",
    keys: ["7"],
    run: (e) => {
      e.digit("7");
    },
  },
  {
    label: "8",
    keys: ["8"],
    run: (e) => {
      e.digit("8");
    },
  },
  {
    label: "9",
    keys: ["9"],
    run: (e) => {
      e.digit("9");
    },
  },
  {
    label: "×",
    keys: ["*", "x"],
    op: "*",
    run: (e) => {
      e.setOp("*");
    },
  },
  {
    label: "4",
    keys: ["4"],
    run: (e) => {
      e.digit("4");
    },
  },
  {
    label: "5",
    keys: ["5"],
    run: (e) => {
      e.digit("5");
    },
  },
  {
    label: "6",
    keys: ["6"],
    run: (e) => {
      e.digit("6");
    },
  },
  {
    label: "−",
    keys: ["-"],
    op: "-",
    run: (e) => {
      e.setOp("-");
    },
  },
  {
    label: "1",
    keys: ["1"],
    run: (e) => {
      e.digit("1");
    },
  },
  {
    label: "2",
    keys: ["2"],
    run: (e) => {
      e.digit("2");
    },
  },
  {
    label: "3",
    keys: ["3"],
    run: (e) => {
      e.digit("3");
    },
  },
  {
    label: "+",
    keys: ["+"],
    op: "+",
    run: (e) => {
      e.setOp("+");
    },
  },
  {
    label: "0",
    keys: ["0"],
    span: 2,
    run: (e) => {
      e.digit("0");
    },
  },
  {
    label: ".",
    keys: ["."],
    run: (e) => {
      e.dot();
    },
  },
  {
    label: "=",
    keys: ["=", "enter", "equals"],
    run: (e) => {
      e.equals();
    },
  },
];

// Run the LAYOUT action a key triggers. Returns false if no key matches (the
// keyboard handler lets it pass through; the script verb turns it into BAD_ARGS).
export function dispatchKey(eng: Engine, raw: string): boolean {
  const k = raw.toLowerCase();
  const entry = LAYOUT.find((key) => key.keys?.includes(k));
  if (!entry) return false;
  entry.run(eng);
  return true;
}
