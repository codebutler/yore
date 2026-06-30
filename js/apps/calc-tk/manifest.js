// "Calc (toolkit)" — a calculator built on the sdk/gui fluent widget toolkit
// (./calc.ts: typed GPUI-style widgets + signal reactivity, no CSS in app
// code). The reference app for the TypeScript toolkit; a normal trusted pc app,
// no sandboxing.
//
// Entry is index.ts; the non-literal specifier dodges TS5097 in this
// gate-checked .js manifest (sw.js transpiles the .ts on fetch).
const ENTRY = "./index" + ".ts";

export const manifest = {
  label: "Calc (toolkit)",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description: "Calculator built on the sdk/gui fluent widget toolkit (typed styling + signals).",
  keywords: ["calculator", "toolkit", "gui", "widgets", "typescript", "signals"],
  module: () => import(ENTRY),
};
