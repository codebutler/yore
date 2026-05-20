// 4-function calculator. Standard pocket-calc state machine: a "current"
// register that gets typed into, a pending operator, and an "accumulator"
// that holds the left-hand side of the pending op. = applies the pending
// op; chaining ops (e.g. 2+3+) applies the previous op before queuing the
// next, which is what people expect from an HP/Casio-style calculator.
//
// The window is created by initCalculator() — no HTML markup elsewhere.

import { importCss } from '../../css-import.js';
const styles = await importCss(import.meta.url, './style.css');
document.adoptedStyleSheets.push(styles);

import { showWindowGroup, hideWindowGroup } from '../../window-actions.js';
import { activateWindow } from '../../windows.js';
import { isTextInput } from '../../keyboard.js';
import { mountWindow } from '../../app-mount.js';
import { loadTemplate } from '../../template-loader.js';

const calc = {
  display: '0',     // string the display shows; also the right-hand operand being typed
  acc: null,        // accumulated left-hand value (number) or null when fresh
  op: null,         // pending operator: '+', '-', '*', '/' or null
  justEvaluated: false, // last action was '=' — next digit starts fresh
  freshOperand: true,   // next digit replaces display instead of appending
};

const MAX_DIGITS = 12;

function calcWin() {
  return document.querySelector('cb-window[title="Calc"]');
}

export function isVisible() {
  const w = calcWin();
  return !!(w && !w.classList.contains('minimized'));
}

// Lazy mount: the window doesn't exist until the user first shows the
// calculator. ensureMounted() runs initCalculator on first invocation
// and caches the promise so re-entry awaits the same load.
let mountPromise = null;
function ensureMounted() {
  if (!mountPromise) mountPromise = initCalculator();
  return mountPromise;
}

export async function show() {
  await ensureMounted();
  showWindowGroup(calcWin());
}

export function hide() {
  const w = calcWin();
  if (w) hideWindowGroup(w);
}

function render() {
  const el = document.getElementById('calc-display');
  if (!el) return;
  el.textContent = calc.display;
  // Toggle pressed-style on the active operator key so the user sees what's
  // queued. There's no pending op once = has been pressed.
  const ops = document.querySelectorAll('#calc-keys .calc-key[data-op]');
  ops.forEach((/** @type {HTMLElement} */ b) => {
    const isActive = !calc.justEvaluated && b.dataset.op === calc.op && !calc.freshOperand === false;
    b.classList.toggle('is-pending', isActive);
  });
}

// Format a JS number for the display: trim trailing zeros, fall back to
// exponential when it won't fit otherwise. Avoids "1.0000000000000002"
// surprises from float math while still showing enough precision.
function fmt(n) {
  if (!isFinite(n)) return 'Error';
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e12 || abs < 1e-6) return n.toExponential(6).replace(/\.?0+e/, 'e');
  // toPrecision then strip trailing zeros, then clamp to MAX_DIGITS chars.
  let s = parseFloat(n.toPrecision(12)).toString();
  if (s.length > MAX_DIGITS) s = parseFloat(n.toPrecision(MAX_DIGITS - 1)).toString();
  return s;
}

function apply(a, b, op) {
  switch (op) {
    case '+': return a + b;
    case '-': return a - b;
    case '*': return a * b;
    case '/': return b === 0 ? Infinity : a / b;
  }
  return b;
}

function inputDigit(d) {
  if (calc.justEvaluated) {
    // Starting a new calculation after =. Drop the previous result.
    calc.acc = null;
    calc.op = null;
    calc.justEvaluated = false;
    calc.display = d;
    calc.freshOperand = false;
  } else if (calc.freshOperand) {
    calc.display = d;
    calc.freshOperand = false;
  } else if (calc.display.replace('-', '').replace('.', '').length < MAX_DIGITS) {
    calc.display = calc.display === '0' ? d : calc.display + d;
  }
  render();
}

function inputDot() {
  if (calc.justEvaluated || calc.freshOperand) {
    calc.display = '0.';
    calc.freshOperand = false;
    calc.justEvaluated = false;
  } else if (!calc.display.includes('.')) {
    calc.display += '.';
  }
  render();
}

function inputOp(op) {
  const cur = parseFloat(calc.display);
  if (calc.acc === null) {
    calc.acc = cur;
  } else if (!calc.freshOperand) {
    // Chained op: collapse the previous one first so 2+3+ shows 5.
    calc.acc = apply(calc.acc, cur, calc.op);
    calc.display = fmt(calc.acc);
  }
  calc.op = op;
  calc.freshOperand = true;
  calc.justEvaluated = false;
  render();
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
  render();
}

function inputClear() {
  calc.display = '0';
  calc.acc = null;
  calc.op = null;
  calc.freshOperand = true;
  calc.justEvaluated = false;
  render();
}

function inputNegate() {
  if (calc.display === '0') return;
  calc.display = calc.display.startsWith('-')
    ? calc.display.slice(1)
    : '-' + calc.display;
  render();
}

function inputPercent() {
  const cur = parseFloat(calc.display);
  // Standard pocket-calc semantics: with a pending op, "X op Y%" means
  // "X op (X * Y / 100)" — so 200+10% = 220. Without a pending op, it's
  // just /100.
  const pct = (calc.acc !== null && calc.op)
    ? calc.acc * cur / 100
    : cur / 100;
  calc.display = fmt(pct);
  calc.freshOperand = false;
  render();
}

// Invoked by cb-window only while the Calculator window is the active
// one — no need to check visibility, focus, or whether another app owns
// the key. Returning false lets the event fall through to global keys.
function onKey(e) {
  if (isTextInput(e)) return false;
  if (e.metaKey || e.ctrlKey || e.altKey) return false;

  const k = e.key;
  if (k >= '0' && k <= '9')          { inputDigit(k); return true; }
  if (k === '.')                     { inputDot(); return true; }
  if (k === '+' || k === '-')        { inputOp(k); return true; }
  if (k === '*' || k === 'x' || k === 'X') { inputOp('*'); return true; }
  if (k === '/')                     { inputOp('/'); return true; }
  if (k === '=' || k === 'Enter')    { inputEquals(); return true; }
  if (k === '%')                     { inputPercent(); return true; }
  if (k === 'Escape' || k === 'Delete' || k.toLowerCase() === 'c') {
    inputClear(); return true;
  }
  if (k === 'Backspace') {
    if (!calc.freshOperand && calc.display.length > 1 && calc.display !== '-0') {
      calc.display = calc.display.slice(0, -1);
      if (calc.display === '' || calc.display === '-') calc.display = '0';
    } else {
      calc.display = '0';
      calc.freshOperand = true;
    }
    render();
    return true;
  }
  return false;
}

export async function initCalculator() {
  const win = await mountWindow({
    app: 'calculator',
    title: 'Calc',
    minimized: true,
    noResize: true,
    noMaximize: true,
    body: () => loadTemplate('js/apps/calculator/template.html', 'tpl-calculator'),
  });

  const keys = win.querySelector('#calc-keys');
  keys.addEventListener('click', (e) => {
    const b = /** @type {HTMLElement} */ (e.target).closest('.calc-key');
    if (!b) return;
    activateWindow(win);
    const bEl = /** @type {HTMLElement} */ (b);
    if (bEl.dataset.digit) inputDigit(bEl.dataset.digit);
    else if (bEl.dataset.op) inputOp(bEl.dataset.op);
    else if (bEl.dataset.action === 'dot') inputDot();
    else if (bEl.dataset.action === 'eq') inputEquals();
    else if (bEl.dataset.action === 'clear') inputClear();
    else if (bEl.dataset.action === 'negate') inputNegate();
    else if (bEl.dataset.action === 'percent') inputPercent();
  });
  win.setKeyHandler(onKey);
  render();
}
