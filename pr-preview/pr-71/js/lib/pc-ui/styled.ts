// styled(Base, styleObjOrFn) — one-off variant factory.
//
// Returns a new widget builder that resolves a style (a static StyleObject or a
// `props => StyleObject` function), shallow-merges it UNDER the call-site
// `style` (so call-site wins), and forwards every other prop + children to
// `Base`. Pure data transform — no DOM, compartment-safe (lives under
// js/lib/pc-ui/**).
import type { ElementSpec, StyleObject } from "./types.ts";

// The base accepts a `style` and an open bag of other props. The returned
// builder's prop shape is `Q` — by default the base's own props `P`, but a
// style FUNCTION can widen it to read extra props (a variant flag): TS infers
// `Q` from the function's parameter type, and the returned widget then accepts
// those props. A static style object leaves `Q = P`.
//
// `Q extends P` enforces that the returned widget always accepts at least
// Base's full prop surface: when a style function widens the accepted props
// (e.g. `(p: BoxProps & { active?: boolean })`), Q is that intersection, which
// still extends P. The extra variant fields are consumed by `styleSpec` and are
// not forwarded to `Base`; the spreading of `rest` into Base is safe because
// every field Base cares about is present (Q ⊇ P means Omit<Q,"style"> ⊇
// Omit<P,"style">). TS cannot verify that invariant through Omit → spread
// reconstruction, so a single `as P` cast at the call-site is required — the
// narrowest correct assertion justified by the Q extends P constraint.
type StyleProp = { style?: StyleObject };
type BaseWidget<P> = (props?: P) => ElementSpec;

export function styled<P extends StyleProp, Q extends P = P>(
  Base: BaseWidget<P>,
  styleSpec: StyleObject | ((props: Q) => StyleObject),
): BaseWidget<Q & StyleProp> {
  return (props?: Q & StyleProp): ElementSpec => {
    // `props` is optional; when absent use an empty object. The empty object is
    // typed as `Q & StyleProp` because Q extends P and all component prop bags
    // are fully optional by design — `{}` satisfies the constraint at runtime.
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const p: Q & StyleProp = props ?? ({} as Q & StyleProp);
    const resolved = typeof styleSpec === "function" ? styleSpec(p) : styleSpec;
    const { style: callSiteStyle, ...rest } = p;
    // styled defaults first, call-site style last → call-site overrides.
    const merged: StyleObject = { ...resolved, ...callSiteStyle };
    // TS cannot prove Omit<Q & StyleProp,"style"> & {style:StyleObject} ≥ P
    // through the Omit+spread path even with Q extends P; unknown pivot required.
    // oxlint-disable-next-line typescript/consistent-type-assertions
    return Base({ ...rest, style: merged } as unknown as P);
  };
}
