// Calculator on pc-ui-solid — desktop primitives over Solid. No HTML, no CSS,
// no DOM. The app describes state + UI in widget terms; pc-ui owns all
// rendering.
//
// Body code below is IDENTICAL to calc-pcui-lit/index.js modulo the
// import path — that's the test of whether the pc-ui surface is a viable
// universal API for pc apps.

import { defineApp, VStack, Grid, Label, Button } from "../../lib/pc-ui-solid/index.js";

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

// Actions take the reactive state as first arg so body's onClick handlers
// AND the keyboard handler can share the same implementations. Without
// this extraction we'd duplicate digit/op/etc. logic.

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
  } else if (!s.display.includes(".")) {
    s.display += ".";
  }
}

function inputOp(s, op) {
  const cur = parseFloat(s.display);
  if (s.acc === null) {
    s.acc = cur;
  } else if (!s.fresh) {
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

export const { create } = defineApp({
  id: "calc-pcui-solid",
  title: "Calc (pc-ui Solid)",
  size: [200, 280],
  noResize: true,

  init: () => ({
    display: "0",
    acc: /** @type {number|null} */ (null),
    op: /** @type {string|null} */ (null),
    justEval: false,
    fresh: true,
  }),

  // active reads are passed as functions so both backends can track them
  // (Lit's re-render reads value, Solid's signal tracks the function).
  body: (s) => {
    const isOp = (op) => () => !s.justEval && s.op === op;
    return VStack(
      { padding: 10, gap: 8 },
      Label(() => s.display, { variant: "display" }),
      Grid(
        { cols: 4, gap: 4 },
        Button("C", { onClick: () => inputClear(s) }),
        Button("±", { onClick: () => inputNegate(s) }),
        Button("%", { onClick: () => inputPercent(s) }),
        Button("÷", { variant: "op", active: isOp("/"), onClick: () => inputOp(s, "/") }),

        Button("7", { onClick: () => inputDigit(s, "7") }),
        Button("8", { onClick: () => inputDigit(s, "8") }),
        Button("9", { onClick: () => inputDigit(s, "9") }),
        Button("×", { variant: "op", active: isOp("*"), onClick: () => inputOp(s, "*") }),

        Button("4", { onClick: () => inputDigit(s, "4") }),
        Button("5", { onClick: () => inputDigit(s, "5") }),
        Button("6", { onClick: () => inputDigit(s, "6") }),
        Button("−", { variant: "op", active: isOp("-"), onClick: () => inputOp(s, "-") }),

        Button("1", { onClick: () => inputDigit(s, "1") }),
        Button("2", { onClick: () => inputDigit(s, "2") }),
        Button("3", { onClick: () => inputDigit(s, "3") }),
        Button("+", { variant: "op", active: isOp("+"), onClick: () => inputOp(s, "+") }),

        Button("0", { span: 2, onClick: () => inputDigit(s, "0") }),
        Button(".", { onClick: () => inputDot(s) }),
        Button("=", { variant: "eq", onClick: () => inputEquals(s) }),
      ),
    );
  },

  // Keyboard handler — same shape as the existing calc apps. The library
  // wires it up via win.setKeyHandler and gates on isTextInput. Shares
  // the module-level input* helpers with the body's click handlers.
  keyboard: (e, s) => {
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
  },
});
