// app.realm.js — the ENTIRE calculator, running inside a ShadowRealm.
//
// There is no DOM here. No `document`, no `window`, no imports of the pc
// app SDK. The only capability this module is handed is `syscall` — the
// one function that crosses the realm's callable boundary (see
// js/realm/gui-host.js). Everything else — the arithmetic engine, the
// UI construction, the event wiring — lives in here, fully isolated.
//
// On top of the raw `syscall(method, ...primitives)` protocol we build a
// small retained-mode toolkit (Widget/Label/Button/Grid) so the app code
// reads like GTK / WinForms: construct widgets, set properties, pack them
// into containers, connect signals. Under the hood every one of those is
// a primitive-only call across the boundary.

// ── Toolkit (GTK/WinForms-style, compiles down to syscalls) ──────────
function makeToolkit(syscall) {
  class Widget {
    constructor(kind) {
      this.id = syscall("create", kind);
    }
    cls(name) {
      syscall("set", this.id, "class", name);
      return this;
    }
    text(s) {
      syscall("set", this.id, "text", s);
      return this;
    }
    on(signal, fn) {
      syscall("connect", this.id, signal, fn);
      return this;
    }
    add(child) {
      syscall("add", this.id, child.id);
      return child;
    }
  }
  class Window extends Widget {
    constructor() {
      super("window");
    }
    title(s) {
      syscall("set", this.id, "title", s);
      return this;
    }
  }
  class Label extends Widget {
    constructor() {
      super("label");
    }
  }
  class Button extends Widget {
    constructor(label) {
      super("button");
      if (label != null) this.text(label);
    }
    pending(on) {
      syscall("set", this.id, "pending", on);
      return this;
    }
  }
  class Grid extends Widget {
    constructor(columns) {
      super("grid");
      syscall("set", this.id, "gridColumns", columns);
    }
    span(child, n) {
      syscall("set", child.id, "span", n);
      return child;
    }
  }
  return { Window, Label, Button, Grid };
}

// ── Engine: the pure 4-function state machine (unchanged logic) ──────
function makeEngine(onChange) {
  const s = { display: "0", acc: null, op: null, justEvaluated: false, fresh: true };
  const MAX = 12;
  const fmt = (n) => {
    if (!isFinite(n)) return "Error";
    if (n === 0) return "0";
    const a = Math.abs(n);
    if (a >= 1e12 || a < 1e-6) return n.toExponential(6).replace(/\.?0+e/, "e");
    let t = parseFloat(n.toPrecision(12)).toString();
    if (t.length > MAX) t = parseFloat(n.toPrecision(MAX - 1)).toString();
    return t;
  };
  const apply = (a, b, op) =>
    op === "+" ? a + b : op === "-" ? a - b : op === "*" ? a * b : b === 0 ? Infinity : a / b;
  const emit = () => onChange(s.display, s.justEvaluated ? null : s.op);

  return {
    digit(d) {
      if (s.justEvaluated) Object.assign(s, { acc: null, op: null, justEvaluated: false });
      if (s.fresh || s.justEvaluated) (s.display = d), (s.fresh = false), (s.justEvaluated = false);
      else if (s.display.replace("-", "").replace(".", "").length < MAX)
        s.display = s.display === "0" ? d : s.display + d;
      emit();
    },
    dot() {
      if (s.justEvaluated || s.fresh) (s.display = "0."), (s.fresh = false), (s.justEvaluated = false);
      else if (!s.display.includes(".")) s.display += ".";
      emit();
    },
    op(op) {
      const cur = parseFloat(s.display);
      if (s.acc === null) s.acc = cur;
      else if (!s.fresh) (s.acc = apply(s.acc, cur, s.op)), (s.display = fmt(s.acc));
      (s.op = op), (s.fresh = true), (s.justEvaluated = false);
      emit();
    },
    equals() {
      if (s.op === null || s.acc === null) return;
      const r = apply(s.acc, parseFloat(s.display), s.op);
      Object.assign(s, { display: fmt(r), acc: r, op: null, fresh: true, justEvaluated: true });
      emit();
    },
    clear() {
      Object.assign(s, { display: "0", acc: null, op: null, fresh: true, justEvaluated: false });
      emit();
    },
    negate() {
      if (s.display !== "0")
        s.display = s.display[0] === "-" ? s.display.slice(1) : "-" + s.display;
      emit();
    },
    percent() {
      const cur = parseFloat(s.display);
      s.display = fmt(s.acc !== null && s.op ? (s.acc * cur) / 100 : cur / 100);
      s.fresh = false;
      emit();
    },
    display: () => s.display,
  };
}

// ── App entry: the host calls this once, handing over the boundary ───
export function start(syscall) {
  const { Window, Label, Button, Grid } = makeToolkit(syscall);

  const win = new Window().title("Calc");
  // The operator buttons, so the engine's onChange can light the pending one.
  const opButtons = {};
  const display = win.add(new Label().cls("calc-display").text("0"));

  const eng = makeEngine((text, pendingOp) => {
    display.text(text);
    for (const op in opButtons) opButtons[op].pending(op === pendingOp);
  });

  const keys = win.add(new Grid(4).cls("calc-keys"));
  // Layout mirrors the classic 4×4 calculator face.
  const layout = [
    ["C", () => eng.clear()],
    ["±", () => eng.negate()],
    ["%", () => eng.percent()],
    ["÷", () => eng.op("/"), "/"],
    ["7", () => eng.digit("7")], ["8", () => eng.digit("8")], ["9", () => eng.digit("9")],
    ["×", () => eng.op("*"), "*"],
    ["4", () => eng.digit("4")], ["5", () => eng.digit("5")], ["6", () => eng.digit("6")],
    ["−", () => eng.op("-"), "-"],
    ["1", () => eng.digit("1")], ["2", () => eng.digit("2")], ["3", () => eng.digit("3")],
    ["+", () => eng.op("+"), "+"],
    ["0", () => eng.digit("0"), null, 2],
    [".", () => eng.dot()],
    ["=", () => eng.equals()],
  ];
  for (const [label, handler, op, span] of layout) {
    const b = new Button(label).cls(op ? "calc-key calc-key--op" : "calc-key").on("clicked", handler);
    if (label === "=") b.cls("calc-key calc-key--eq");
    if (span) keys.span(b, span);
    if (op) opButtons[op] = b;
    keys.add(b);
  }

  // Physical keyboard, routed through the host's key broker. Only the
  // primitive key fields cross the boundary; we return true to consume.
  win.on("key", (key, ctrl, meta, alt) => {
    if (ctrl || meta || alt) return false;
    if (key >= "0" && key <= "9") return eng.digit(key), true;
    if (key === ".") return eng.dot(), true;
    if (key === "+" || key === "-") return eng.op(key), true;
    if (key === "*" || key === "x" || key === "X") return eng.op("*"), true;
    if (key === "/") return eng.op("/"), true;
    if (key === "=" || key === "Enter") return eng.equals(), true;
    if (key === "%") return eng.percent(), true;
    if (key === "Escape" || key === "Delete" || key.toLowerCase() === "c")
      return eng.clear(), true;
    return false;
  });
}
