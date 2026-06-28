// "Calc (new)" — the calculator rewritten on the TypeScript GUI toolkit
// (sdk/gui/). Proof that a pc app can be authored in .ts against a
// transport-agnostic retained-mode toolkit and mounted in a real cb-window.
//
// The entry module is index.ts. A gate-checked .js (this manifest is in the
// jsconfig include) cannot reference a literal ".ts" specifier — tsc rejects
// it (TS5097, allowImportingTsExtensions off). Building the specifier as a
// non-literal keeps tsc happy; sw.js transpiles the .ts on fetch at runtime.
const ENTRY = "./index" + ".ts";

export const manifest = {
  label: "Calc (new)",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description: "Calculator rewritten on the TypeScript GUI toolkit (sdk/gui).",
  keywords: ["calculator", "math", "toolkit", "typescript", "gui"],
  module: () => import(ENTRY),
};
