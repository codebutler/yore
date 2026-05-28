// Calc on pcfn-react — single React function component.
//
// Apps openly use React hooks: useState for state. Compare to:
//   * pcfn-solid-*  uses createMutable (object proxy, run-once body)
//   * pcfn-preact   uses useSignal (.value access, body re-runs)
//   * pcfn-react    useState pair, body re-runs (this file)
//
// React's setState pattern with functional updates (`setX(prev => …)`)
// avoids stale-closure bugs when handlers fire after state has moved on.

import { useState } from "../../../vendor/react/react.mjs";
import {
  defineApp,
  VStack,
  Grid,
  Label,
  Button,
  useKeyHandler,
} from "../../lib/pcfn-react/index.js";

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
  // One combined state object — most idiomatic React pattern for related
  // fields that mutate together. Compare to Preact's N-signal approach.
  const [state, setState] = useState({
    display: "0",
    acc: /** @type {number|null} */ (null),
    op: /** @type {string|null} */ (null),
    justEval: false,
    fresh: true,
  });

  const inputDigit = (d) =>
    setState((s) => {
      if (s.justEval) return { display: d, acc: null, op: null, justEval: false, fresh: false };
      if (s.fresh) return { ...s, display: d, fresh: false };
      if (s.display.replace("-", "").replace(".", "").length < MAX_DIGITS) {
        return { ...s, display: s.display === "0" ? d : s.display + d };
      }
      return s;
    });

  const inputDot = () =>
    setState((s) => {
      if (s.justEval || s.fresh) return { ...s, display: "0.", fresh: false, justEval: false };
      if (!s.display.includes(".")) return { ...s, display: s.display + "." };
      return s;
    });

  const inputOp = (newOp) =>
    setState((s) => {
      const cur = parseFloat(s.display);
      let acc = s.acc;
      let display = s.display;
      if (acc === null) acc = cur;
      else if (!s.fresh) {
        acc = apply(acc, cur, s.op);
        display = fmt(acc);
      }
      return { ...s, acc, display, op: newOp, fresh: true, justEval: false };
    });

  const inputEquals = () =>
    setState((s) => {
      if (s.op === null || s.acc === null) return s;
      const result = apply(s.acc, parseFloat(s.display), s.op);
      return { ...s, display: fmt(result), acc: result, op: null, fresh: true, justEval: true };
    });

  const inputClear = () =>
    setState({ display: "0", acc: null, op: null, fresh: true, justEval: false });

  const inputNegate = () =>
    setState((s) => {
      if (s.display === "0") return s;
      return {
        ...s,
        display: s.display.startsWith("-") ? s.display.slice(1) : "-" + s.display,
      };
    });

  const inputPercent = () =>
    setState((s) => {
      const cur = parseFloat(s.display);
      const pct = s.acc !== null && s.op ? (s.acc * cur) / 100 : cur / 100;
      return { ...s, display: fmt(pct), fresh: false };
    });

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

  const isOp = (which) => !state.justEval && state.op === which;

  return VStack(
    { padding: 10, gap: 8 },
    Label({ text: state.display, variant: "display" }),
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
  id: "calc-pcfn-react",
  title: "Calc (pcfn React)",
  size: [200, 280],
  noResize: true,
  component: Calc,
});
