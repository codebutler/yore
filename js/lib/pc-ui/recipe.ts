// Chakra-v2-shaped style recipe — carried from the prior pc-ui work on branch
// claude/jolly-sagan-aH8AO (js/lib/pc-ui-recipes/define-recipe.js), ported to TS.
// Same idea as the `sv()` (style-variants) API of timphandev/css-variants: a
// declarative variant grammar that resolves to a MERGED emotion style object —
// NOT class strings (per the emotion-only CSS model: only reset.css is global;
// everything else is style:{} emotion hashes). Widgets define their variant×size
// matrices through this instead of ad-hoc if/else or lookup maps.
//
//   const buttonRecipe = defineRecipe({
//     baseStyle: { … },
//     variants:  { default: {…}, primary: {…}, subtle: {…}, … },
//     sizes:     { sm: {…}, md: {…}, lg: {…} },
//     defaultProps: { variant: "default", size: "md" },
//     compoundVariants: [{ variant: "primary", size: "lg", css: {…} }],
//   });
//   buttonRecipe({ variant: "primary", size: "lg" }) // → merged StyleObject
//
// State branches use emotion's native nested selectors inside the style objects:
//   "&:hover" / "&:active" / "&.is-active" (our class-based on/selected state).
// The DOM backend hands the merged object straight to emotion.css(); a canvas
// backend walks it and picks the branch from its own state lookup — one idiom,
// both backends (the recipe stays backend-agnostic).
import type { StyleObject } from "./types.ts";

export interface RecipeConfig {
  baseStyle?: StyleObject;
  // FLAT, keyed by variant VALUE → StyleObject (the resolver reads
  // `variants[p.variant]` as one merged style block — the sv()/Chakra-v2
  // single-`variant`-axis shape, not a per-prop variant matrix). A
  // StyleObject's own nested selector blocks (`&:hover`, `&.is-active`)
  // carry the state branches.
  variants?: Record<string, StyleObject>;
  sizes?: Record<string, StyleObject>;
  defaultProps?: Record<string, string>;
  compoundVariants?: Array<Record<string, string | StyleObject> & { css: StyleObject }>;
}

export type RecipeProps = { variant?: string; size?: string } & Record<string, string | undefined>;

// Returns a resolver: given variant/size props, produce the merged StyleObject.
export function defineRecipe(cfg: RecipeConfig): (props?: RecipeProps) => StyleObject {
  const baseStyle = cfg.baseStyle ?? {};
  const variants = cfg.variants ?? {};
  const sizes = cfg.sizes ?? {};
  const defaultProps = cfg.defaultProps ?? {};
  const compoundVariants = cfg.compoundVariants ?? [];

  return function resolve(props: RecipeProps = {}): StyleObject {
    const p: Record<string, string | undefined> = { ...defaultProps, ...props };
    const merged = clone(baseStyle);
    if (p.variant && variants[p.variant]) deepMerge(merged, variants[p.variant]);
    if (p.size && sizes[p.size]) deepMerge(merged, sizes[p.size]);
    for (const cv of compoundVariants) {
      const matches = Object.keys(cv).every((k) => k === "css" || cv[k] === p[k]);
      if (matches && cv.css) deepMerge(merged, cv.css as StyleObject);
    }
    return merged;
  };
}

function clone(o: StyleObject): StyleObject {
  return deepMerge({}, o);
}

// Merge `b` into `a` in place. Plain objects (incl. "&:hover" / "&.is-active"
// selector blocks) recurse; everything else overwrites.
function deepMerge(a: StyleObject, b: StyleObject): StyleObject {
  for (const [k, v] of Object.entries(b)) {
    const av = (a as Record<string, unknown>)[k];
    if (isPlainObject(v) && isPlainObject(av)) deepMerge(av as StyleObject, v as StyleObject);
    else if (isPlainObject(v)) (a as Record<string, unknown>)[k] = clone(v as StyleObject);
    else (a as Record<string, unknown>)[k] = v;
  }
  return a;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v != null && typeof v === "object" && !Array.isArray(v);
}
