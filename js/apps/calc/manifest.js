// "Calc" — a four-function calculator built on the sdk/gui fluent widget
// toolkit (./calc.ts: typed GPUI-style widgets + signal reactivity, no CSS in
// app code). A normal trusted pc app; also the reference app for the toolkit.
//
// Entry is index.ts; the non-literal specifiers dodge TS5097 in this
// gate-checked .js manifest (sw.js transpiles the .ts on fetch).
const ENTRY = "./index" + ".ts";
const SCRIPTING = "./scripting" + ".ts";

export const manifest = {
  label: "Calc",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description: "Calculator.",
  keywords: ["calculator", "math", "arithmetic", "compute", "numbers", "add", "subtract"],
  help: "js/apps/calc/help.md",
  module: () => import(ENTRY),

  // Scriptable surface — verb SCHEMA here; verb HANDLERS in ./scripting.ts
  // (loaded lazily by the dispatcher). See docs/cross-app-scripting.md §7.
  scripting: () => import(SCRIPTING),
  verbs: {
    press: {
      description:
        "Press one key on the calculator. `key` is a digit 0-9, an operator (+ - * /), '=' or 'enter', '.', 'C' or 'clear', '±' or 'negate', or '%' or 'percent'.",
      args: { key: { type: "string" } },
    },
    display: {
      description: "Return the calculator's current display as a string.",
      args: {},
      returns: { type: "string" },
    },
    clear: {
      description: "Reset the calculator to 0.",
      args: {},
    },
  },
};
