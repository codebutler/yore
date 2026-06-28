// calc.ts — the calculator, rewritten on the typed GUI toolkit.
//
// Fully transport-agnostic: it imports the Host *interface* and the
// toolkit, never a concrete host or the DOM. The engine is a small state
// machine that publishes its display + pending-operator as reactive State;
// the view binds widgets to that state, so there's no hand-rolled render()
// — updates flow declaratively.

import type { Host } from "../../../sdk/gui/host.ts";
import {
  Window,
  Label,
  Button,
  Grid,
  State,
  map,
  type Readable,
} from "../../../sdk/gui/toolkit.ts";

type Op = "+" | "-" | "*" | "/";

const MAX_DIGITS = 12;

function fmt(n: number): string {
  if (!Number.isFinite(n)) return "Error";
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e12 || abs < 1e-6) return n.toExponential(6).replace(/\.?0+e/, "e");
  let s = parseFloat(n.toPrecision(12)).toString();
  if (s.length > MAX_DIGITS) s = parseFloat(n.toPrecision(MAX_DIGITS - 1)).toString();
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

/** Pocket-calculator state machine. Exposes reactive outputs only. */
export class Engine {
  readonly display = new State<string>("0");
  readonly pending = new State<Op | null>(null);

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
      if (cur.replace("-", "").replace(".", "").length < MAX_DIGITS) {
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
    const result = applyOp(this.acc, this.cur(), this.op);
    this.display.set(fmt(result));
    this.acc = result;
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

interface Key {
  label: string;
  run: () => void;
  op?: Op;
  span?: number;
}

/** Build the calculator UI against any Host; returns the window widget. */
export function mountCalc(host: Host): Window {
  const eng = new Engine();
  const win = new Window(host).title("Calc");

  win.add(new Label(host).cls("calc-display").bindText(eng.display));

  const keys = win.add(new Grid(host, 4).cls("calc-keys"));
  const layout: Key[] = [
    { label: "C", run: () => eng.clear() },
    { label: "±", run: () => eng.negate() },
    { label: "%", run: () => eng.percent() },
    { label: "÷", run: () => eng.setOp("/"), op: "/" },
    { label: "7", run: () => eng.digit("7") },
    { label: "8", run: () => eng.digit("8") },
    { label: "9", run: () => eng.digit("9") },
    { label: "×", run: () => eng.setOp("*"), op: "*" },
    { label: "4", run: () => eng.digit("4") },
    { label: "5", run: () => eng.digit("5") },
    { label: "6", run: () => eng.digit("6") },
    { label: "−", run: () => eng.setOp("-"), op: "-" },
    { label: "1", run: () => eng.digit("1") },
    { label: "2", run: () => eng.digit("2") },
    { label: "3", run: () => eng.digit("3") },
    { label: "+", run: () => eng.setOp("+"), op: "+" },
    { label: "0", run: () => eng.digit("0"), span: 2 },
    { label: ".", run: () => eng.dot() },
    { label: "=", run: () => eng.equals() },
  ];

  for (const k of layout) {
    const base = k.op
      ? "calc-key calc-key--op"
      : k.label === "="
        ? "calc-key calc-key--eq"
        : "calc-key";
    const button = new Button(host, k.label).cls(base).onClick(k.run);
    if (k.span) keys.span(button, k.span);
    if (k.op) {
      const op = k.op;
      const isActive: Readable<boolean> = map(eng.pending, (p) => p === op);
      button.bindClass("is-pending", isActive);
    }
    keys.add(button);
  }

  win.onKey((e) => {
    if (e.ctrl || e.meta || e.alt) return false;
    const k = e.key;
    if (k >= "0" && k <= "9") return (eng.digit(k), true);
    if (k === ".") return (eng.dot(), true);
    if (k === "+" || k === "-" || k === "*" || k === "/") return (eng.setOp(k), true);
    if (k === "x" || k === "X") return (eng.setOp("*"), true);
    if (k === "=" || k === "Enter") return (eng.equals(), true);
    if (k === "%") return (eng.percent(), true);
    if (k === "Escape" || k === "Delete" || k.toLowerCase() === "c") return (eng.clear(), true);
    return false;
  });

  return win;
}
