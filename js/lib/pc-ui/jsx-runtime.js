// JSX automatic runtime endpoint for sucrase's jsxImportSource.
//
// Apps and pc-ui widgets write JSX; sucrase compiles
//   <Window title="foo" />
// to
//   import { jsx } from "/js/lib/pc-ui/jsx-runtime";
//   jsx(Window, { title: "foo" });
//
// Re-exports Solid's automatic runtime. The future canvas backend
// substitutes its own /js/lib/pc-ui-canvas/jsx-runtime via the SES
// module map.
//
// TODO Phase 0: once vendor/solid is in place, switch to:
//   export { jsx, jsxs, Fragment } from "../../../vendor/solid/h/jsx-runtime.mjs";

export function jsx(type, props) {
  if (typeof type === "function") return type(props);
  throw new Error("jsx-runtime: Solid runtime not wired up yet (Phase 0 TODO)");
}
export function jsxs(type, props) {
  return jsx(type, props);
}
export const Fragment = Symbol.for("pc-ui.Fragment");
