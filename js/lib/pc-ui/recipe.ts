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
import type { StyleObject, StyleValue } from "./types.ts";

export interface RecipeConfig {
  baseStyle?: StyleObject;
  // FLAT, keyed by variant VALUE → StyleObject (the resolver reads
  // `variants[p.variant]` as one merged style block — the sv()/Chakra-v2
  // single-`variant`-axis shape, not a per-prop variant matrix). A
  // StyleObject's own nested selector blocks (`&:hover`, `&.is-active`)
  // carry the state branches.
  variants?: Partial<Record<string, StyleObject>>;
  sizes?: Partial<Record<string, StyleObject>>;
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
    const variantStyle = p.variant !== undefined ? variants[p.variant] : undefined;
    if (variantStyle !== undefined) deepMerge(merged, variantStyle);
    const sizeStyle = p.size !== undefined ? sizes[p.size] : undefined;
    if (sizeStyle !== undefined) deepMerge(merged, sizeStyle);
    for (const cv of compoundVariants) {
      const matches = Object.keys(cv).every((k) => k === "css" || cv[k] === p[k]);
      if (matches) deepMerge(merged, cv.css);
    }
    return merged;
  };
}

/** Multi-slot variant grammar config (Chakra-v2 / slot-recipe shape). */
export interface SlotRecipeConfig {
  /** Named render slots (e.g. ["root", "label", "icon"]). */
  slots: string[];
  /** Per-slot base styles applied before any variant resolution. */
  baseStyle?: Partial<Record<string, StyleObject>>;
  /** Per-variant, per-slot style overrides. */
  variants?: Partial<Record<string, Partial<Record<string, StyleObject>>>>;
  /** Per-size, per-slot style overrides. */
  sizes?: Partial<Record<string, Partial<Record<string, StyleObject>>>>;
  /** Default variant/size props applied when the caller omits them. */
  defaultProps?: Record<string, string>;
  /** Compound variants that match when ALL listed prop keys equal their values. */
  compoundVariants?: Array<Record<string, string | Record<string, StyleObject>> & { css: Record<string, StyleObject> }>;
}

/**
 * Multi-slot sibling of defineRecipe. Returns a resolver that produces a
 * Record<slot, StyleObject> — one merged style object per declared slot.
 *
 * Resolution order per slot (later layers win):
 *   baseStyle[slot] → variants[p.variant]?.[slot] → sizes[p.size]?.[slot]
 *   → matching compoundVariants' css[slot]
 */
export function defineSlotRecipe(cfg: SlotRecipeConfig): (props?: RecipeProps) => Record<string, StyleObject> {
  const slots = cfg.slots;
  const baseStyle = cfg.baseStyle ?? {};
  const variants = cfg.variants ?? {};
  const sizes = cfg.sizes ?? {};
  const defaultProps = cfg.defaultProps ?? {};
  const compoundVariants = cfg.compoundVariants ?? [];

  return function resolve(props: RecipeProps = {}): Record<string, StyleObject> {
    const p: Record<string, string | undefined> = { ...defaultProps, ...props };
    const result: Record<string, StyleObject> = {};
    for (const slot of slots) {
      const merged = clone(baseStyle[slot] ?? {});
      const variantSlot = p.variant !== undefined ? variants[p.variant]?.[slot] : undefined;
      if (variantSlot !== undefined) deepMerge(merged, variantSlot);
      const sizeSlot = p.size !== undefined ? sizes[p.size]?.[slot] : undefined;
      if (sizeSlot !== undefined) deepMerge(merged, sizeSlot);
      for (const cv of compoundVariants) {
        const matches = Object.keys(cv).every((k) => k === "css" || cv[k] === p[k]);
        if (matches && cv.css[slot] !== undefined) deepMerge(merged, cv.css[slot]);
      }
      result[slot] = merged;
    }
    return result;
  };
}

function clone(o: StyleObject): StyleObject {
  return deepMerge({}, o);
}

// Merge `b` into `a` in place. Plain objects (incl. "&:hover" / "&.is-active"
// selector blocks) recurse; everything else overwrites.
function deepMerge(a: StyleObject, b: StyleObject): StyleObject {
  for (const [k, v] of Object.entries(b)) {
    const av: StyleValue = a[k];
    if (isStyleObject(v) && isStyleObject(av)) deepMerge(av, v);
    else if (isStyleObject(v)) a[k] = clone(v);
    else a[k] = v;
  }
  return a;
}

// Narrows a StyleValue to StyleObject. Any plain-object StyleValue is a nested
// StyleObject by construction — StyleObject is the only object-typed StyleValue.
function isStyleObject(v: StyleValue): v is StyleObject {
  return v != null && typeof v === "object" && !Array.isArray(v);
}
