// 4-function calculator — Van/VanX rendering variant.
//
// Same state machine as js/apps/calc/ (typed current register, pending
// operator, accumulator; HP/Casio-style chaining). What's different:
//
//   * State lives in a `vanX.reactive({...})` proxy. Reads inside Van
//     bindings auto-subscribe; writes notify any binding that read the
//     field. No manual render() — mutating `calc.display = "0"` is what
//     updates the DOM.
//   * Markup is built inline with Van tag builders (`div`, `button`),
//     so there's no template.html. Reactive parts are passed as
//     functions: `div({class:"calc-display"}, () => calc.display)` and
//     `class: () => "calc-key calc-key--op" + (pending ? " is-pending" : "")`.
//
// CSS is unchanged — adopted into the window's shadow root via the
// `styles` manifest entry, same as the stock calc.

import { van, vanX } from "../../../vendor/van/van.mjs";
import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { activateWindow } from "../../windows.js";
import { isTextInput } from "../../keyboard.js";
import { mountWindow, getSingletonWindow } from "../../app-mount.js";

const { div, button } = van.tags;
const MAX_DIGITS = 12;

export function create() {
  // Plain-object shape, wrapped in a Proxy that turns every leaf into a
  // van.state under the hood. Writes auto-notify Van bindings that read
  // the same field; reads inside a binding auto-subscribe.
  const calc = vanX.reactive({
    display: "0", // string the display shows; also the right-hand operand being typed
    acc: /** @type {number|null} */ (null), // accumulated left-hand value, null when fresh
    op: /** @type {string|null} */ (null), // pending operator: '+', '-', '*', '/' or null
    justEvaluated: false, // last action was '=' — next digit starts fresh
    freshOperand: true, // next digit replaces display instead of appending
  });

  // Captured during setup so button onclicks can route activateWindow back
  // to the cb-window — `closest('cb-window')` can't cross the shadow boundary.
  let winRef = /** @type {HTMLElement|null} */ (null);

  function calcWin() {
    return getSingletonWindow("calc-van");
  }

  function isVisible() {
    const w = calcWin();
    return !!(w && !w.classList.contains("minimized"));
  }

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

  function inputDigit(d) {
    if (calc.justEvaluated) {
      calc.acc = null;
      calc.op = null;
      calc.justEvaluated = false;
      calc.display = d;
      calc.freshOperand = false;
    } else if (calc.freshOperand) {
      calc.display = d;
      calc.freshOperand = false;
    } else if (calc.display.replace("-", "").replace(".", "").length < MAX_DIGITS) {
      calc.display = calc.display === "0" ? d : calc.display + d;
    }
  }

  function inputDot() {
    if (calc.justEvaluated || calc.freshOperand) {
      calc.display = "0.";
      calc.freshOperand = false;
      calc.justEvaluated = false;
    } else if (!calc.display.includes(".")) {
      calc.display += ".";
    }
  }

  function inputOp(op) {
    const cur = parseFloat(calc.display);
    if (calc.acc === null) {
      calc.acc = cur;
    } else if (!calc.freshOperand) {
      calc.acc = apply(calc.acc, cur, calc.op);
      calc.display = fmt(calc.acc);
    }
    calc.op = op;
    calc.freshOperand = true;
    calc.justEvaluated = false;
  }

  function inputEquals() {
    if (calc.op === null || calc.acc === null) return;
    const cur = parseFloat(calc.display);
    const result = apply(calc.acc, cur, calc.op);
    calc.display = fmt(result);
    calc.acc = result;
    calc.op = null;
    calc.freshOperand = true;
    calc.justEvaluated = true;
  }

  function inputClear() {
    calc.display = "0";
    calc.acc = null;
    calc.op = null;
    calc.freshOperand = true;
    calc.justEvaluated = false;
  }

  function inputNegate() {
    if (calc.display === "0") return;
    calc.display = calc.display.startsWith("-") ? calc.display.slice(1) : "-" + calc.display;
  }

  function inputPercent() {
    const cur = parseFloat(calc.display);
    // Standard pocket-calc semantics: "X op Y%" means "X op (X * Y / 100)".
    const pct = calc.acc !== null && calc.op ? (calc.acc * cur) / 100 : cur / 100;
    calc.display = fmt(pct);
    calc.freshOperand = false;
  }

  function onKey(e) {
    if (isTextInput(e)) return false;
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
    if (k === "Backspace") {
      if (!calc.freshOperand && calc.display.length > 1 && calc.display !== "-0") {
        calc.display = calc.display.slice(0, -1);
        if (calc.display === "" || calc.display === "-") calc.display = "0";
      } else {
        calc.display = "0";
        calc.freshOperand = true;
      }
      return true;
    }
    return false;
  }

  // Each button gets its own onclick (no event delegation). press() wraps
  // the action with activateWindow so clicking a key brings the window
  // to front, matching the stock calc.
  const press = (fn) => () => {
    if (winRef) activateWindow(winRef);
    fn();
  };

  function digitKey(d) {
    return button(
      {
        class: "calc-key" + (d === "0" ? " calc-key--wide" : ""),
        onclick: press(() => inputDigit(d)),
      },
      d,
    );
  }

  function opKey(op, label) {
    return button(
      {
        // Function-valued attr: re-runs when calc.op / calc.justEvaluated
        // change. No render() / classList.toggle ceremony.
        class: () =>
          "calc-key calc-key--op" + (!calc.justEvaluated && calc.op === op ? " is-pending" : ""),
        onclick: press(() => inputOp(op)),
      },
      label,
    );
  }

  function actionKey(label, fn, extraCls = "") {
    return button(
      {
        class: "calc-key" + (extraCls ? " " + extraCls : ""),
        onclick: press(fn),
      },
      label,
    );
  }

  function buildBody() {
    return div(
      { class: "calc-body" },
      // Function-as-child: Van replaces the text node in place when
      // calc.display changes. No #calc-display id, no querySelector.
      div({ class: "calc-display" }, () => calc.display),
      div(
        { class: "calc-keys" },
        actionKey("C", inputClear),
        actionKey("±", inputNegate),
        actionKey("%", inputPercent),
        opKey("/", "÷"),
        digitKey("7"),
        digitKey("8"),
        digitKey("9"),
        opKey("*", "×"),
        digitKey("4"),
        digitKey("5"),
        digitKey("6"),
        opKey("-", "−"),
        digitKey("1"),
        digitKey("2"),
        digitKey("3"),
        opKey("+", "+"),
        digitKey("0"),
        actionKey(".", inputDot),
        actionKey("=", inputEquals, "calc-key--eq"),
      ),
    );
  }

  async function show() {
    const win = await mountWindow({
      app: "calc-van",
      title: "Calc (Van)",
      singleton: true,
      minimized: true,
      noResize: true,
      noMaximize: true,
      isolated: true,
      styles: [styleSheet],
      body: buildBody,
      setup: (w) => {
        winRef = w;
        w.setKeyHandler(onKey);
      },
    });
    showWindowGroup(win);
  }

  function hide() {
    const w = calcWin();
    if (w) hideWindowGroup(w);
  }

  return { show, hide, isVisible };
}
