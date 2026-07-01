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
import { View, mountView, type ViewCx } from "../../../sdk/gui/view.ts";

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
}

interface Key {
  label: string;
  run: (e: Engine) => void;
  // Keyboard inputs (lowercased e.key) and script-verb aliases that trigger
  // this action, in addition to clicking the button.
  keys?: string[];
  op?: Op;
  span?: number;
}
const LAYOUT: Key[] = [
  { label: "C", keys: ["c", "clear", "escape", "delete"], run: (e) => e.clear() },
  { label: "±", keys: ["±", "negate"], run: (e) => e.negate() },
  { label: "%", keys: ["%", "percent"], run: (e) => e.percent() },
  { label: "÷", keys: ["/"], op: "/", run: (e) => e.setOp("/") },
  { label: "7", keys: ["7"], run: (e) => e.digit("7") },
  { label: "8", keys: ["8"], run: (e) => e.digit("8") },
  { label: "9", keys: ["9"], run: (e) => e.digit("9") },
  { label: "×", keys: ["*", "x"], op: "*", run: (e) => e.setOp("*") },
  { label: "4", keys: ["4"], run: (e) => e.digit("4") },
  { label: "5", keys: ["5"], run: (e) => e.digit("5") },
  { label: "6", keys: ["6"], run: (e) => e.digit("6") },
  { label: "−", keys: ["-"], op: "-", run: (e) => e.setOp("-") },
  { label: "1", keys: ["1"], run: (e) => e.digit("1") },
  { label: "2", keys: ["2"], run: (e) => e.digit("2") },
  { label: "3", keys: ["3"], run: (e) => e.digit("3") },
  { label: "+", keys: ["+"], op: "+", run: (e) => e.setOp("+") },
  { label: "0", keys: ["0"], span: 2, run: (e) => e.digit("0") },
  { label: ".", keys: ["."], run: (e) => e.dot() },
  { label: "=", keys: ["=", "enter", "equals"], run: (e) => e.equals() },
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

function displayView(eng: Engine): Label {
  return new Label()
    .id("display")
    .bg(accent(0.04))
    .color(fg(0.9))
    .border(accent(0.3))
    .rounded(0)
    .padX(10)
    .padY(8)
    .minW(0)
    .align("right")
    .size(26)
    .lineHeight(1.05)
    .font("'Bitcount Single Ink','VT323',monospace")
    .nowrap()
    .bindText(eng.display);
}

function keypadView(eng: Engine, cx: ViewCx): Grid {
  return new Grid()
    .cols(4)
    .gap(4)
    .children(LAYOUT.map((k) => keyView(eng, k, cx)));
}

// One keypad button, restoring the original calculator look and feel exactly:
// square 18px keys with no rounding; digits wash to 0.1 on hover / 0.18 on
// press; operators sit at dim 0.07 and wash to 0.16; "=" sits at 0.18 and
// washes to 0.28; the pending operator is highlighted at 0.28 with bright text
// (a selected state that outranks hover/press). Per-key refinements override
// the shared Button defaults; the shared Button is left generic for other apps.
// Each key is a stateful element (`.id`) whose click dispatches the key's named
// action through the ViewContext (GPUI actions + cx.listener) — the same action
// the keymap fires on keydown — instead of calling the engine directly.
function keyView(eng: Engine, k: Key, cx: ViewCx): Button {
  return new Button(k.label)
    .id(k.label)
    .size(18)
    .rounded(0)
    .padX(0)
    .padY(8)
    .onClick(cx.listener(() => cx.dispatch(k.label)))
    .when(k.label === "=", (b) =>
      b
        .bg(accent(0.18))
        .weight(600)
        .hover((x) => x.bg(accent(0.28)))
        .active((x) => x.bg(accent(0.28))),
    )
    .whenSome(k.op, (b, op) =>
      b
        .bg(accent(0.07))
        .weight(600)
        .hover((x) => x.bg(accent(0.16)))
        .active((x) => x.bg(accent(0.16)))
        .selected(
          computed(() => eng.pending.get() === op),
          (x) => x.bg(accent(0.28)).color(fg(1)),
        ),
    )
    .when(k.op == null && k.label !== "=", (b) =>
      b.hover((x) => x.bg(accent(0.1))).active((x) => x.bg(accent(0.18))),
    )
    .whenSome(k.span, (b, span) => b.colSpan(span));
}

// Calc as a GPUI-shaped View: the Engine is an owned model (cx.new); every
// LAYOUT key is a named action; the keyboard keymap and the buttons both
// dispatch those actions. render(cx) runs once under the View's ownership scope
// and wires fine-grained bindings — the display/keypad views bind to the
// engine's signals and update in place (no re-render).
class CalcView extends View<Window> {
  engine!: Engine;

  render(cx: ViewCx): Window {
    const model = cx.new(new Engine()); // GPUI cx.new — owned model
    const eng = (this.engine = model.peek());

    // Actions + keymap: each key label is an action running the engine method;
    // the keymap binds keyboard keys (and passes modifier chords through).
    const keymap: Record<string, string> = {};
    for (const k of LAYOUT) {
      cx.action(k.label, () => k.run(eng));
      for (const key of k.keys ?? []) keymap[key] = k.label;
    }
    cx.bindKeys(keymap);

    return new Window(cx.chrome)
      .title("Calc")
      .flexCol()
      .gap(8)
      .p(10)
      .w(200)
      .boxBorder()
      .child(displayView(eng))
      .child(keypadView(eng, cx));
  }
}

export function mountCalc(chrome: WindowChrome): Engine {
  const view = new CalcView();
  mountView(chrome, view);
  return view.engine;
}
