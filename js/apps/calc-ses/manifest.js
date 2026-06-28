// "Calc (SES)" — the SAME TypeScript toolkit calculator (sdk/gui/examples/calc.ts),
// but run CONFINED inside an SES Compartment: a fresh globalThis with no
// ambient DOM/network. The app can't reach `document`; it only ever receives
// a host capability object (a DomHost, which lives in the trusted realm) and
// drives the UI through it. Proof that the same object-oriented app — passed a
// LIVE host object, no handle marshalling — runs sandboxed under SES.
//
// Entry is index.ts; non-literal specifier dodges TS5097 in this gate-checked
// .js manifest (sw.js transpiles the .ts on fetch).
const ENTRY = "./index" + ".ts";

export const manifest = {
  label: "Calc (SES)",
  kind: "app",
  category: "tool",
  icon: "px-calculator",
  description: "Calculator confined in an SES Compartment (no DOM; driven via an endowed host).",
  keywords: ["calculator", "ses", "sandbox", "compartment", "secure", "toolkit"],
  module: () => import(ENTRY),
};
