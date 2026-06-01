// Toggle-control recipe — the v1 base.css chrome for native checkbox/radio,
// re-created in emotion (the v2 CSS model: only reset.css is global, so v1's
// global `input[type="checkbox"], input[type="radio"]` rule must be baked into
// the v2 Checkbox/Radio primitives).
//
// Faithful transcription of origin/main css/base.css lines ~181-195:
//   accent-color : rgb(var(--c-accent) / 0.9)   (the native checked fill/dot)
//   margin       : 0                              (zero the UA margin so list
//                                                  rows line up — v1's comment)
//
// NOTE: v1's `:disabled` rule (opacity/cursor) lists only the TEXT inputs, NOT
// checkbox/radio — so disabled toggles keep the native UA look. We match that:
// no :disabled override here.
import type { StyleObject } from "../types.ts";

export const toggleControlStyle: StyleObject = {
  accentColor: "rgb(var(--c-accent) / 0.9)",
  margin: "0",
};
