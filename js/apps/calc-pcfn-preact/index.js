// Calc on pcfn-preact — single Preact function component.
//
// Apps openly use Preact + @preact/signals — useSignal for individual
// reactive values. Compare to calc-pcfn-solid-* which uses createMutable
// for a single object proxy: the body code looks similar but state lives
// in N signals rather than one mutable store.
//
// Preact's function components RE-RUN on signal-subscribed reads
// changing (vs Solid's run-once model). The thunk pattern (`() => sig.value`)
// still works because the function is called during the component's
// re-render and the read inside subscribes the component.

import { useSignal } from "../../../vendor/preact/preact.mjs";
import {
  defineApp,
  VStack,
  Grid,
  Label,
  Button,
  useKeyHandler,
} from "../../lib/pcfn-preact/index.js";

const MAX_DIGITS = 12;

function fmt(n) {
  if (!isFinite(n)) return "Error";
  if (n === 0) return "0";
  const abs = Math.abs(n);
  if (abs >= 1e12 || abs < 1e-6) return n.toExponential(6).replace(/\.?0+e/, "e");
  let s = parseFloat(n.toPrecision(12)).toString();
  if (s.length > MAX_DIGITS) s = parseFloat(n.toPrecision(MAX_DIGITS - 1)).toString();
  return s;
}

function apply(a, b, op) {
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

function Calc() {
  // Each state field is its own signal — idiomatic Preact pattern.
  const display = useSignal("0");
  const acc = useSignal(/** @type {number|null} */ (null));
  const op = useSignal(/** @type {string|null} */ (null));
  const justEval = useSignal(false);
  const fresh = useSignal(true);

  const inputDigit = (d) => {
    if (justEval.value) {
      acc.value = null;
      op.value = null;
      justEval.value = false;
      display.value = d;
      fresh.value = false;
    } else if (fresh.value) {
      display.value = d;
      fresh.value = false;
    } else if (display.value.replace("-", "").replace(".", "").length < MAX_DIGITS) {
      display.value = display.value === "0" ? d : display.value + d;
    }
  };
  const inputDot = () => {
    if (justEval.value || fresh.value) {
      display.value = "0.";
      fresh.value = false;
      justEval.value = false;
    } else if (!display.value.includes(".")) {
      display.value += ".";
    }
  };
  const inputOp = (newOp) => {
    const cur = parseFloat(display.value);
    if (acc.value === null) acc.value = cur;
    else if (!fresh.value) {
      acc.value = apply(acc.value, cur, op.value);
      display.value = fmt(acc.value);
    }
    op.value = newOp;
    fresh.value = true;
    justEval.value = false;
  };
  const inputEquals = () => {
    if (op.value === null || acc.value === null) return;
    const result = apply(acc.value, parseFloat(display.value), op.value);
    display.value = fmt(result);
    acc.value = result;
    op.value = null;
    fresh.value = true;
    justEval.value = true;
  };
  const inputClear = () => {
    display.value = "0";
    acc.value = null;
    op.value = null;
    fresh.value = true;
    justEval.value = false;
  };
  const inputNegate = () => {
    if (display.value === "0") return;
    display.value = display.value.startsWith("-") ? display.value.slice(1) : "-" + display.value;
  };
  const inputPercent = () => {
    const cur = parseFloat(display.value);
    const pct = acc.value !== null && op.value ? (acc.value * cur) / 100 : cur / 100;
    display.value = fmt(pct);
    fresh.value = false;
  };

  useKeyHandler((e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    const k = e.key;
    if (k >= "0" && k <= "9") {
      inputDigit(k);
      return true;
    }
    if (k === ".") {
      inputDot();
      return true;
    }
    if (k === "+" || k === "-") {
      inputOp(k);
      return true;
    }
    if (k === "*" || k === "x" || k === "X") {
      inputOp("*");
      return true;
    }
    if (k === "/") {
      inputOp("/");
      return true;
    }
    if (k === "=" || k === "Enter") {
      inputEquals();
      return true;
    }
    if (k === "%") {
      inputPercent();
      return true;
    }
    if (k === "Escape" || k === "Delete" || k.toLowerCase() === "c") {
      inputClear();
      return true;
    }
    return false;
  });

  const isOp = (which) => () => !justEval.value && op.value === which;

  return VStack(
    { padding: 10, gap: 8 },
    Label({ text: () => display.value, variant: "display" }),
    Grid(
      { cols: 4, gap: 4 },
      Button({ label: "C", onClick: inputClear }),
      Button({ label: "±", onClick: inputNegate }),
      Button({ label: "%", onClick: inputPercent }),
      Button({ label: "÷", variant: "op", active: isOp("/"), onClick: () => inputOp("/") }),

      Button({ label: "7", onClick: () => inputDigit("7") }),
      Button({ label: "8", onClick: () => inputDigit("8") }),
      Button({ label: "9", onClick: () => inputDigit("9") }),
      Button({ label: "×", variant: "op", active: isOp("*"), onClick: () => inputOp("*") }),

      Button({ label: "4", onClick: () => inputDigit("4") }),
      Button({ label: "5", onClick: () => inputDigit("5") }),
      Button({ label: "6", onClick: () => inputDigit("6") }),
      Button({ label: "−", variant: "op", active: isOp("-"), onClick: () => inputOp("-") }),

      Button({ label: "1", onClick: () => inputDigit("1") }),
      Button({ label: "2", onClick: () => inputDigit("2") }),
      Button({ label: "3", onClick: () => inputDigit("3") }),
      Button({ label: "+", variant: "op", active: isOp("+"), onClick: () => inputOp("+") }),

      Button({ label: "0", span: 2, onClick: () => inputDigit("0") }),
      Button({ label: ".", onClick: inputDot }),
      Button({ label: "=", variant: "eq", onClick: inputEquals }),
    ),
  );
}

export const { create } = defineApp({
  id: "calc-pcfn-preact",
  title: "Calc (pcfn Preact)",
  size: [200, 280],
  noResize: true,
  component: Calc,
});
