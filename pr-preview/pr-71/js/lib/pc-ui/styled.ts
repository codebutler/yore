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
type StyleProp = { style?: StyleObject };
type BaseWidget<P> = (props?: P) => ElementSpec;

export function styled<P extends StyleProp, Q extends object = P>(
  Base: BaseWidget<P>,
  styleSpec: StyleObject | ((props: Q) => StyleObject),
): BaseWidget<Q & StyleProp> {
  return (props?: Q & StyleProp): ElementSpec => {
    const p = (props ?? {}) as Q & StyleProp;
    const resolved = typeof styleSpec === "function" ? styleSpec(p) : styleSpec;
    const { style: callSiteStyle, ...rest } = p as Q & StyleProp;
    // styled defaults first, call-site style last → call-site overrides.
    const merged: StyleObject = { ...resolved, ...(callSiteStyle ?? {}) };
    return Base({ ...rest, style: merged } as unknown as P);
  };
}
