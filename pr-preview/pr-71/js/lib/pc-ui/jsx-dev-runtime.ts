// JSX automatic-runtime DEV endpoint resolved by `<jsxImportSource>/jsx-dev-
// runtime` when a transpiler runs the JSX transform in development mode (Bun's
// test transpiler does this; sucrase in the browser uses the production
// `./jsx-runtime.ts`). The dev transform emits `jsxDEV(type, props, key,
// isStaticChildren, source, self)` instead of `jsx`/`jsxs`. Our inert-spec
// runtime ignores the extra dev-only positional args (key/source/self) — props
// already carries `children` — so `jsxDEV` just delegates to the production
// `jsx`. Keep this in lockstep with ./jsx-runtime.ts.
import { jsx, Fragment } from "./jsx-runtime.ts";

type Props = Parameters<typeof jsx>[1];

export function jsxDEV(type: unknown, props?: Props): unknown {
  return jsx(type, props);
}

export { Fragment };
// The JSX *type* namespace is NOT re-exported here: it is a type-only namespace
// (no runtime value) so a value re-export would fail at runtime, and tsc resolves
// the JSX namespace for the automatic transform from the production
// ./jsx-runtime.ts — this dev endpoint only needs the runtime values above.
