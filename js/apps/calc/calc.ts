// calc.ts — the calculator, on the GPUI-style toolkit. The engine publishes its
// state as signals; the view is built with typed fluent widgets that bind to
// those signals (Solid model — fine-grained, retained). No CSS anywhere; the
// app talks to its window only through the WindowChrome seam.

import {
  Window,
  Label,
  Grid,
  Button,
  signal,
  computed,
  accent,
  fg,
  type WindowChrome,
} from "../../../sdk/gui/toolkit.ts";

type Op = "+" | "-" | "*" | "/";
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

  // Dispatch one key — the shared mapping behind both the keyboard handler and
  // the scriptable `press` verb. Accepts the chars users would type, plus the
  // English aliases ("enter"/"equals" → =, "clear" → C, "negate", "percent").
  // Returns false for an unrecognised key (the keyboard handler lets it pass
  // through; the verb turns false into a BAD_ARGS error).
  pressKey(raw: string): boolean {
    const k = raw.length === 1 ? raw : raw.toLowerCase();
    if (k >= "0" && k <= "9") {
      this.digit(k);
      return true;
    }
    if (k === ".") {
      this.dot();
      return true;
    }
    if (k === "+" || k === "-" || k === "*" || k === "/") {
      this.setOp(k);
      return true;
    }
    if (k === "x" || k === "X") {
      this.setOp("*");
      return true;
    }
    if (k === "=" || k === "enter" || k === "equals") {
      this.equals();
      return true;
    }
    if (k === "C" || k === "c" || k === "clear" || k === "escape" || k === "delete") {
      this.clear();
      return true;
    }
    if (k === "±" || k === "negate") {
      this.negate();
      return true;
    }
    if (k === "%" || k === "percent") {
      this.percent();
      return true;
    }
    return false;
  }
}

interface Key {
  label: string;
  run: () => void;
  op?: Op;
  span?: number;
}

export function mountCalc(chrome: WindowChrome): Engine {
  const eng = new Engine();

  const win = new Window(chrome).title("Calc").flexCol().gap(8).p(10).w(220).boxBorder();

  win.add(
    new Label()
      .bg(accent(0.04))
      .color(fg(0.9))
      .border(accent(0.3))
      .rounded(2)
      .padX(10)
      .padY(8)
      .align("right")
      .size(26)
      .font("'Bitcount Single Ink','VT323',monospace")
      .nowrap()
      .bindText(eng.display),
  );

  const keys = win.add(new Grid().cols(4).gap(4));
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
    keys.add(
      new Button(k.label)
        .onClick(k.run)
        .when(k.op != null || k.label === "=", (b) => b.primary())
        .whenSome(k.op, (b, op) => b.active(computed(() => eng.pending.get() === op)))
        .whenSome(k.span, (b, span) => b.colSpan(span)),
    );
  }

  win.onKey((e) => {
    if (e.ctrl || e.meta || e.alt) return false;
    return eng.pressKey(e.key);
  });

  return eng;
}
