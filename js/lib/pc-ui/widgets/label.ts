// Label widget — 8 variants × 3 sizes (spec §Widget catalog).
//
// A thin composition over the Text primitive: a variant→style map + a size→style
// map merged onto a <span>. Colors come strictly from the theme tokens
// (css/tokens.css) — never a hardcoded palette (CLAUDE.md §CSS conventions).
// Pure data builder, no DOM (lives under js/lib/pc-ui/).
import { Text } from "../primitives.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type LabelVariant =
  | "default"
  | "muted"
  | "caption"
  | "heading"
  | "code"
  | "link"
  | "value"
  | "error";
export type LabelSize = "sm" | "md" | "lg";

// Size → font-size / line-height. md is the inherited UI baseline.
const SIZE_STYLE: Record<LabelSize, StyleObject> = {
  sm: { fontSize: "12px", lineHeight: "1.3" },
  md: { fontSize: "14px", lineHeight: "1.4" },
  lg: { fontSize: "18px", lineHeight: "1.4" },
};

// Variant → style. Colors are token-derived (rgb(var(--c-*) / α)); no literal
// hex. `error` uses --c-warn (the project's attention token — there is no
// separate error token in tokens.css; CLAUDE.md routes attention through warn).
const VARIANT_STYLE: Record<LabelVariant, StyleObject> = {
  default: { color: "rgb(var(--c-fg))" },
  muted: { color: "rgb(var(--c-fg) / 0.6)" },
  caption: {
    color: "rgb(var(--c-fg) / 0.55)",
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  heading: { color: "rgb(var(--c-fg))", fontWeight: "bold" },
  code: {
    fontFamily: "ui-monospace, monospace",
    color: "rgb(var(--c-fg))",
  },
  link: {
    color: "rgb(var(--c-accent))",
    cursor: "var(--cursor-pointer)",
    "&:hover": { textDecoration: "underline" },
  },
  value: {
    color: "rgb(var(--c-fg))",
    fontVariantNumeric: "tabular-nums",
  },
  error: { color: "rgb(var(--c-warn))" },
};

export interface LabelProps {
  variant?: LabelVariant;
  size?: LabelSize;
  style?: StyleObject;
  class?: string;
  title?: string;
  children?: WidgetTree;
}

export function Label(props: LabelProps = {}): ElementSpec {
  const variant = props.variant ?? "default";
  const size = props.size ?? "md";
  const style: StyleObject = {
    ...SIZE_STYLE[size],
    ...VARIANT_STYLE[variant],
    ...(props.style ?? {}),
  };
  return Text({ style, class: props.class, title: props.title, children: props.children });
}
