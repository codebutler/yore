// Form-control recipe — the v1 base.css form chrome, re-created in emotion (the
// v2 CSS model: only reset.css is global, so the chrome that v1 got for free
// from the global `input/textarea/select` rules must be baked into the v2
// primitives themselves). One source of truth for Input / TextArea /
// NativeSelect; Range / Checkbox / Radio carry their own (more involved)
// re-creations in their own primitives.
//
// Values are a faithful transcription of origin/main css/base.css lines ~103-145
// (the `input[type=text|password|…], textarea, select` block + ::placeholder +
// :focus + :disabled), with tokens resolved to the SAME rgb(var(--token)/α) the
// v1 rule used — so the rendered pixels match. Token-only colors flip with
// light/dark automatically (NO per-app dark override).
//
//   font  : 'VT323', monospace / 14px / letter-spacing 0.03em
//   color : rgb(var(--c-fg) / 0.9)
//   bg    : var(--bg-input)
//   border: 1px solid rgb(var(--c-accent) / 0.4)
//   pad   : 4px 6px ; box-sizing: border-box
//   ::placeholder : rgb(var(--c-fg) / 0.4)
//   :focus        : outline 1px solid rgb(var(--c-accent) / 0.6); outline-offset -1px
//   :disabled     : opacity .55 ; cursor not-allowed
import type { StyleObject, StyleValue } from "../types.ts";

// The base form-field chrome (input / textarea / select share this in v1). A
// plain StyleObject (not a defineRecipe resolver) because there's no variant
// axis — the three primitives differ only in element type, not chrome.
export const formControlStyle: StyleObject = {
  fontFamily: '"VT323", monospace',
  fontSize: "14px",
  letterSpacing: "0.03em",
  color: "rgb(var(--c-fg) / 0.9)",
  background: "var(--bg-input)",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  padding: "4px 6px",
  boxSizing: "border-box",
  "&::placeholder": { color: "rgb(var(--c-fg) / 0.4)" },
  "&:focus": { outline: "1px solid rgb(var(--c-accent) / 0.6)", outlineOffset: "-1px" },
  "&:disabled": { opacity: "0.55", cursor: "var(--cursor-not-allowed)" },
};

// ── Shared style merge ────────────────────────────────────────────────────
// Merge a caller's `style` on top of a baked base, CALLER WINS. Nested selector
// blocks (`&:focus`, `&::placeholder`, `&::-webkit-slider-thumb`, …) merge
// one level deep so a caller can tweak a focus color without dropping the rest
// of the base focus block; everything else overwrites. Same merge semantics as
// recipe.ts's internal deepMerge (kept local so primitives don't import the
// whole recipe runtime just for the merge).
export function mergeFormStyle(base: StyleObject, override?: StyleObject): StyleObject {
  const out: StyleObject = {};
  // Clone base (one level deep for nested selector blocks).
  for (const [k, v] of Object.entries(base)) {
    out[k] = isStyleObject(v) ? { ...v } : v;
  }
  if (!override) return out;
  for (const [k, v] of Object.entries(override)) {
    const cur = out[k];
    if (isStyleObject(v) && isStyleObject(cur)) {
      out[k] = { ...cur, ...v };
    } else {
      out[k] = v;
    }
  }
  return out;
}

// Narrows a StyleValue to StyleObject: a plain-object StyleValue IS a StyleObject
// (the only other object-shaped StyleValue alternatives are functions, which
// Array.isArray / typeof guard rules out). Narrowing to StyleObject (rather than
// Record<string,unknown>) lets the spread result type-check as StyleValue without
// any cast.
function isStyleObject(v: StyleValue): v is StyleObject {
  return v != null && typeof v === "object" && !Array.isArray(v);
}
