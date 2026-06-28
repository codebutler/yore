// app.realm.js — the ENTIRE calculator, running inside a ShadowRealm.
//
// There is no DOM here. No `document`, no `window`, no imports of the pc
// app SDK. The only capability this module is handed is `syscall` — the
// one function that crosses the realm's callable boundary (typed
// RealmSyscall; see js/types/realm-gui.d.ts and js/realm/gui-host.js).
// Everything else — the arithmetic engine, the UI construction, the event
// wiring — lives in here, fully isolated.
//
// On top of the raw `syscall(method, ...primitives)` protocol we build a
// small retained-mode toolkit (Widget/Label/Button/Grid) so the app code
// reads like GTK / WinForms: construct widgets, set properties, pack them
// into containers, connect signals. Under the hood every one of those is
// a primitive-only call across the boundary, and every call is typed.

// ── Toolkit (GTK/WinForms-style, compiles down to typed syscalls) ────
/** @param {RealmSyscall} syscall */
function makeToolkit(syscall) {
  class Widget {
    /** @param {RealmControlKind} kind */
    constructor(kind) {
      /** @type {RealmHandle} */
      this.id = syscall("create", kind);
    }
    /** @param {string} name */
    cls(name) {
      syscall("set", this.id, "class", name);
      return this;
    }
    /** @param {string} s */
    text(s) {
      syscall("set", this.id, "text", s);
      return this;
    }
    /**
     * @template {Widget} T
     * @param {T} child
     * @returns {T}
     */
    add(child) {
      syscall("add", this.id, child.id);
      return child;
    }
  }

  class Window extends Widget {
    constructor() {
      super("window");
    }
    /** @param {string} s */
    title(s) {
      syscall("set", this.id, "title", s);
      return this;
    }
    /** @param {RealmKeyHandler} fn */
    onKey(fn) {
      syscall("connectKey", this.id, fn);
      return this;
    }
  }

  class Label extends Widget {
    constructor() {
      super("label");
    }
  }

  class Button extends Widget {
    /** @param {string} [label] */
    constructor(label) {
      super("button");
      if (label != null) this.text(label);
    }
    /** @param {RealmClickHandler} fn */
    onClick(fn) {
      syscall("connectClick", this.id, fn);
      return this;
    }
    /** @param {boolean} on */
    pending(on) {
      syscall("set", this.id, "pending", on);
      return this;
    }
  }

  class Grid extends Widget {
    /** @param {number} columns */
    constructor(columns) {
      super("grid");
      syscall("set", this.id, "gridColumns", columns);
    }
    /**
     * @param {Widget} child
     * @param {number} n
     */
    span(child, n) {
      syscall("set", child.id, "span", n);
      return child;
    }
  }

  return { Window, Label, Button, Grid };
}

// ── Engine: the pure 4-function state machine (unchanged logic) ──────
/** @param {(display: string, pendingOp: string | null) => void} onChange */
function makeEngine(onChange) {
  const MAX = 12;
  const s = {
    display: "0",
    acc: /** @type {number | null} */ (null),
    op: "",
    justEvaluated: false,
    fresh: true,
  };

  /** @param {number} n */
  function fmt(n) {
    if (!isFinite(n)) return "Error";
    if (n === 0) return "0";
    const a = Math.abs(n);
    if (a >= 1e12 || a < 1e-6) return n.toExponential(6).replace(/\.?0+e/, "e");
    let t = parseFloat(n.toPrecision(12)).toString();
    if (t.length > MAX) t = parseFloat(n.toPrecision(MAX - 1)).toString();
    return t;
  }
  /**
   * @param {number} a
   * @param {number} b
   * @param {string} op
   */
  function apply(a, b, op) {
    if (op === "+") return a + b;
    if (op === "-") return a - b;
    if (op === "*") return a * b;
    return b === 0 ? Infinity : a / b;
  }
  function emit() {
    onChange(s.display, s.justEvaluated ? null : s.op || null);
  }

  return {
    /** @param {string} d */
    digit(d) {
      if (s.justEvaluated) {
        s.acc = null;
        s.op = "";
      }
      if (s.fresh || s.justEvaluated) {
        s.display = d;
        s.fresh = false;
        s.justEvaluated = false;
      } else if (s.display.replace("-", "").replace(".", "").length < MAX) {
        s.display = s.display === "0" ? d : s.display + d;
      }
      emit();
    },
    dot() {
      if (s.justEvaluated || s.fresh) {
        s.display = "0.";
        s.fresh = false;
        s.justEvaluated = false;
      } else if (!s.display.includes(".")) {
        s.display += ".";
      }
      emit();
    },
    /** @param {string} op */
    op(op) {
      const cur = parseFloat(s.display);
      if (s.acc === null) {
        s.acc = cur;
      } else if (!s.fresh) {
        s.acc = apply(s.acc, cur, s.op);
        s.display = fmt(s.acc);
      }
      s.op = op;
      s.fresh = true;
      s.justEvaluated = false;
      emit();
    },
    equals() {
      if (s.op === "" || s.acc === null) return;
      const r = apply(s.acc, parseFloat(s.display), s.op);
      s.display = fmt(r);
      s.acc = r;
      s.op = "";
      s.fresh = true;
      s.justEvaluated = true;
      emit();
    },
    clear() {
      s.display = "0";
      s.acc = null;
      s.op = "";
      s.fresh = true;
      s.justEvaluated = false;
      emit();
    },
    negate() {
      if (s.display !== "0") {
        s.display = s.display[0] === "-" ? s.display.slice(1) : "-" + s.display;
      }
      emit();
    },
    percent() {
      const cur = parseFloat(s.display);
      s.display = fmt(s.acc !== null && s.op ? (s.acc * cur) / 100 : cur / 100);
      s.fresh = false;
      emit();
    },
  };
}

// ── App entry: the host calls this once, handing over the boundary ───
/** @param {RealmSyscall} syscall */
export function start(syscall) {
  const { Window, Label, Button, Grid } = makeToolkit(syscall);

  const win = new Window().title("Calc");
  const display = win.add(new Label().cls("calc-display").text("0"));

  // Operator buttons, keyed by op, so the engine's onChange can light the
  // pending one.
  /** @type {Record<string, InstanceType<ReturnType<typeof makeToolkit>["Button"]>>} */
  const opButtons = {};

  const eng = makeEngine((textValue, pendingOp) => {
    display.text(textValue);
    for (const op of Object.keys(opButtons)) opButtons[op].pending(op === pendingOp);
  });

  const keys = win.add(new Grid(4).cls("calc-keys"));

  // Layout mirrors the classic 4×4 calculator face: [label, handler, op?, span?].
  /** @type {Array<[string, RealmClickHandler, string?, number?]>} */
  const layout = [
    ["C", () => eng.clear()],
    ["±", () => eng.negate()],
    ["%", () => eng.percent()],
    ["÷", () => eng.op("/"), "/"],
    ["7", () => eng.digit("7")],
    ["8", () => eng.digit("8")],
    ["9", () => eng.digit("9")],
    ["×", () => eng.op("*"), "*"],
    ["4", () => eng.digit("4")],
    ["5", () => eng.digit("5")],
    ["6", () => eng.digit("6")],
    ["−", () => eng.op("-"), "-"],
    ["1", () => eng.digit("1")],
    ["2", () => eng.digit("2")],
    ["3", () => eng.digit("3")],
    ["+", () => eng.op("+"), "+"],
    ["0", () => eng.digit("0"), undefined, 2],
    [".", () => eng.dot()],
    ["=", () => eng.equals()],
  ];

  for (const [label, handler, op, span] of layout) {
    let className = "calc-key";
    if (op) className = "calc-key calc-key--op";
    else if (label === "=") className = "calc-key calc-key--eq";
    const b = new Button(label).cls(className).onClick(handler);
    if (span) keys.span(b, span);
    if (op) opButtons[op] = b;
    keys.add(b);
  }

  // Physical keyboard, routed through the host's key broker. Only the
  // primitive key fields cross the boundary; return true to consume.
  win.onKey((key, ctrl, meta, alt) => {
    if (ctrl || meta || alt) return false;
    if (key >= "0" && key <= "9") {
      eng.digit(key);
      return true;
    }
    if (key === ".") {
      eng.dot();
      return true;
    }
    if (key === "+" || key === "-") {
      eng.op(key);
      return true;
    }
    if (key === "*" || key === "x" || key === "X") {
      eng.op("*");
      return true;
    }
    if (key === "/") {
      eng.op("/");
      return true;
    }
    if (key === "=" || key === "Enter") {
      eng.equals();
      return true;
    }
    if (key === "%") {
      eng.percent();
      return true;
    }
    if (key === "Escape" || key === "Delete" || key.toLowerCase() === "c") {
      eng.clear();
      return true;
    }
    return false;
  });
}
