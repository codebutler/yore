// FormField recipe — the label + control + helper/error wrapper (Phase-2 plan
// Task 10). The widget's one variant axis is "state": `default` (a helper /
// no message) vs `error` (the message routes through the project's attention
// token, --c-warn). That axis lives here as a declarative recipe
// (widget-variants-via-recipes: NOT a hand-rolled lookup map), resolving to a
// DESCENDANT-SELECTOR block that recolors the message marker (data-form-message)
// when the field is in error.
//
// There is no dedicated v1 cb-form-field component — the look is v1's general
// form aesthetics from css/base.css (a plain label above a form control, with a
// muted helper line below): a vertical stack, gap'd, with the label at the
// inherited foreground and the message muted. The error path swaps the message
// color to rgb(var(--c-warn)) (CLAUDE.md §CSS — the project routes attention
// through --c-warn; there is NO separate error token). No hover wash, no cursor,
// no outline, no transition — v1's form layout carries none, so neither does
// this (the widget adds NO affordance v1 lacks).
//
// Token-only colors that flip with light/dark automatically — NO per-app
// @media (prefers-color-scheme) override (css-model rule). The descendant
// selector keys off the message marker (data-form-message) stamped by
// widgets/form-field.ts, kept in sync with MESSAGE_ATTR there.
import { defineRecipe } from "../recipe.ts";

export const formFieldRecipe = defineRecipe({
  baseStyle: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    // The message line is muted by default (a helper hint), matching v1's dim
    // secondary text. The error variant recolors it below.
    "& [data-form-message]": {
      fontSize: "12px",
      lineHeight: "1.3",
      color: "rgb(var(--c-fg) / 0.6)",
    },
  },
  // The "state" axis (carried as the recipe `variant` slot): error recolors the
  // message to the attention/warn token. Keyed off the same message marker so
  // the error look needs no separate class.
  variants: {
    default: {},
    error: {
      "& [data-form-message]": { color: "rgb(var(--c-warn))" },
    },
  },
  defaultProps: { variant: "default" },
});
