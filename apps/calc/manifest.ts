// "Calc" — a four-function calculator built on the sdk/gui fluent widget
// toolkit (./view.ts: typed GPUI-style widgets + signal reactivity, no CSS in
// app code; ./engine.ts: the arithmetic state machine). A normal trusted pc
// app; also the reference app for the toolkit.
//
// Entry is index.ts; sw.js transpiles the .ts on fetch.
export const manifest = {
  label: "Calc",
  kind: "app",
  category: "accessories",
  icon: "px-calculator",
  description: "Calculator.",
  keywords: ["calculator", "math", "arithmetic", "compute", "numbers", "add", "subtract"],
  help: "js/apps/calc/help.md",
  module: () => import("./index.ts"),

  // Scriptable surface — verb names/descriptions here; the Zod arg SCHEMAS and
  // the HANDLERS live in ./scripting.ts (loaded lazily by the dispatcher, which
  // validates against `schemas.<verb>`). See docs/cross-app-scripting.md §7.
  scripting: () => import("./scripting.ts"),
  verbs: {
    press: {
      description:
        "Press one key on the calculator. `key` is a digit 0-9, an operator (+ - * /), '=' or 'enter', '.', 'C' or 'clear', '±' or 'negate', or '%' or 'percent'.",
    },
    display: {
      description: "Return the calculator's current display as a string.",
      returns: { type: "string" },
      raises: false, // read-only query — don't raise the window (issue #440)
    },
    clear: { description: "Reset the calculator to 0." },
    evaluate: {
      description:
        "Compute a whole arithmetic expression in one call and return the result, e.g. evaluate({expression: '1+1'}) → '2'. Use this instead of pressing keys one at a time. Supports digits, '.', and + - * / (left-to-right, like a four-function calculator; no parentheses).",
      args: { expression: { type: "string" } },
      returns: { type: "string" },
    },
  },
};
