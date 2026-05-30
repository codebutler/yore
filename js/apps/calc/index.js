// Calc — 4-function calculator. Standard pocket-calc state machine:
// a "current" display register, an accumulator, a pending operator,
// and a couple of flags for "ready to take next input" / "just hit
// equals".
//
// Built on the pc-ui widget library. Backend resolution is via the
// host page's import map: index.html maps "pc-ui" → pc-ui-dom (the
// production target); canvas-demo.html maps to pc-ui-canvas (the
// parked exploratory backend, kept for portability sanity-checks).

import { createMutable } from "solid-js";
import { defineApp, VStack, Grid, Label, Button, useKeyHandler } from "pc-ui";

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

function inputDigit(s, d) {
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
}

function inputDot(s) {
  if (s.justEval || s.fresh) {
    s.display = "0.";
    s.fresh = false;
    s.justEval = false;
  } else if (!s.display.includes(".")) s.display += ".";
}

function inputOp(s, op) {
  const cur = parseFloat(s.display);
  if (s.acc === null) s.acc = cur;
  else if (!s.fresh) {
    s.acc = apply(s.acc, cur, s.op);
    s.display = fmt(s.acc);
  }
  s.op = op;
  s.fresh = true;
  s.justEval = false;
}

function inputEquals(s) {
  if (s.op === null || s.acc === null) return;
  const result = apply(s.acc, parseFloat(s.display), s.op);
  s.display = fmt(result);
  s.acc = result;
  s.op = null;
  s.fresh = true;
  s.justEval = true;
}

function inputClear(s) {
  s.display = "0";
  s.acc = null;
  s.op = null;
  s.fresh = true;
  s.justEval = false;
}

function inputNegate(s) {
  if (s.display === "0") return;
  s.display = s.display.startsWith("-") ? s.display.slice(1) : "-" + s.display;
}

function inputPercent(s) {
  const cur = parseFloat(s.display);
  const pct = s.acc !== null && s.op ? (s.acc * cur) / 100 : cur / 100;
  s.display = fmt(pct);
  s.fresh = false;
}

function Calc() {
  const s = createMutable({
    display: "0",
    acc: /** @type {number|null} */ (null),
    op: /** @type {string|null} */ (null),
    justEval: false,
    fresh: true,
  });

  useKeyHandler((e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    const k = e.key;
    if (k >= "0" && k <= "9") {
      inputDigit(s, k);
      return true;
    }
    if (k === ".") {
      inputDot(s);
      return true;
    }
    if (k === "+" || k === "-") {
      inputOp(s, k);
      return true;
    }
    if (k === "*" || k === "x" || k === "X") {
      inputOp(s, "*");
      return true;
    }
    if (k === "/") {
      inputOp(s, "/");
      return true;
    }
    if (k === "=" || k === "Enter") {
      inputEquals(s);
      return true;
    }
    if (k === "%") {
      inputPercent(s);
      return true;
    }
    if (k === "Escape" || k === "Delete" || k.toLowerCase() === "c") {
      inputClear(s);
      return true;
    }
    return false;
  });

  const isOp = (op) => () => !s.justEval && s.op === op;

  return VStack(
    { padding: 10, gap: 8 },
    Label({ text: () => s.display, variant: "display" }),
    Grid(
      { cols: 4, gap: 4 },
      Button({ label: "C", onClick: () => inputClear(s) }),
      Button({ label: "±", onClick: () => inputNegate(s) }),
      Button({
        icon: "pixelarticons/v1:percent",
        variant: "subtle",
        onClick: () => inputPercent(s),
      }),
      Button({ label: "÷", variant: "subtle", active: isOp("/"), onClick: () => inputOp(s, "/") }),

      Button({ label: "7", onClick: () => inputDigit(s, "7") }),
      Button({ label: "8", onClick: () => inputDigit(s, "8") }),
      Button({ label: "9", onClick: () => inputDigit(s, "9") }),
      Button({
        icon: "close",
        variant: "subtle",
        active: isOp("*"),
        onClick: () => inputOp(s, "*"),
      }),

      Button({ label: "4", onClick: () => inputDigit(s, "4") }),
      Button({ label: "5", onClick: () => inputDigit(s, "5") }),
      Button({ label: "6", onClick: () => inputDigit(s, "6") }),
      Button({
        icon: "minus",
        variant: "subtle",
        active: isOp("-"),
        onClick: () => inputOp(s, "-"),
      }),

      Button({ label: "1", onClick: () => inputDigit(s, "1") }),
      Button({ label: "2", onClick: () => inputDigit(s, "2") }),
      Button({ label: "3", onClick: () => inputDigit(s, "3") }),
      Button({
        icon: "plus",
        variant: "subtle",
        active: isOp("+"),
        onClick: () => inputOp(s, "+"),
      }),

      Button({ label: "0", span: 2, onClick: () => inputDigit(s, "0") }),
      Button({ label: ".", onClick: () => inputDot(s) }),
      Button({ label: "=", variant: "primary", onClick: () => inputEquals(s) }),
    ),
  );
}

export const { create } = defineApp({
  id: "calc",
  title: "Calc",
  size: [200, 295],
  noResize: true,
  noMaximize: true,
  component: Calc,
});
