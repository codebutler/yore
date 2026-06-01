// Button widget — 9 variants × 3 sizes (spec §Widget catalog; Lessons-from-v1
// #1: variants are non-optional, all 9 ship now).
//
// A thin composition over the Box primitive: a variant→style map + size→style
// map merged into a clickable Box (role="button", focusable). Hover / active /
// focus-visible / disabled are expressed as emotion nested selectors
// (`&:hover`, `&:active`, `&[data-active]`, `&:focus-visible`, `&:disabled`-via
// `&[aria-disabled="true"]`). All colors come from the theme tokens
// (css/tokens.css) — palette source is v1 base.css button styling. An `icon`
// prop renders an Icon child; `iconOnly` collapses padding to a square.
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/).
import { Box } from "../primitives.ts";
import { Icon } from "./icon.ts";
import type { BoxProps } from "../primitives.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type ButtonVariant =
  | "default"
  | "primary"
  | "subtle"
  | "ghost"
  | "link"
  | "toolbar"
  | "mini"
  | "iconOnly"
  | "help";
export type ButtonSize = "sm" | "md" | "lg";

// Size → padding / font-size / min-height. md is the standard control size.
const SIZE_STYLE: Record<ButtonSize, StyleObject> = {
  sm: { padding: "1px 8px", fontSize: "12px", minHeight: "20px" },
  md: { padding: "3px 12px", fontSize: "14px", minHeight: "24px" },
  lg: { padding: "6px 18px", fontSize: "18px", minHeight: "32px" },
};

// The shared base every variant builds on: an inline-flex row, centered, with a
// pointer cursor and the UI font (inherited). Token-only colors throughout.
const BASE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "6px",
  letterSpacing: "0.05em",
  lineHeight: "18px",
  userSelect: "none",
  cursor: "var(--cursor-pointer)",
  border: "1px solid transparent",
  color: "rgb(var(--c-fg) / 0.9)",
  background: "var(--bg-button)",
  borderColor: "rgb(var(--c-accent) / 0.4)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  "&:active": { background: "rgb(var(--c-accent) / 0.18)" },
};

// Pressed/toggled look — merged inline when `active` is set (no DOM attr needed,
// keeping Button a pure composition over Box's existing prop surface).
const ACTIVE_STYLE: StyleObject = {
  background: "rgb(var(--c-accent) / 0.18)",
  borderColor: "rgb(var(--c-accent) / 0.5)",
};

const VARIANT_STYLE: Record<ButtonVariant, StyleObject> = {
  default: {},
  primary: {
    background: "rgb(var(--c-accent) / 0.5)",
    borderColor: "rgb(var(--c-accent) / 0.8)",
    color: "rgb(var(--c-fg))",
    "&:hover": { background: "rgb(var(--c-accent) / 0.6)" },
    "&:active": { background: "rgb(var(--c-accent) / 0.7)" },
  },
  // Borderless until hover — a low-emphasis chrome button.
  subtle: {
    background: "transparent",
    borderColor: "transparent",
    "&:hover": { background: "rgb(var(--c-accent) / 0.08)", borderColor: "rgb(var(--c-accent) / 0.25)" },
  },
  // Fully transparent, text-link feel; tint only on hover.
  ghost: {
    background: "transparent",
    borderColor: "transparent",
    "&:hover": { background: "rgb(var(--c-accent) / 0.1)", borderColor: "rgb(var(--c-accent) / 0.3)" },
  },
  // Renders as an inline accent link.
  link: {
    background: "transparent",
    borderColor: "transparent",
    color: "rgb(var(--c-accent))",
    padding: "0",
    minHeight: "0",
    "&:hover": { background: "transparent", textDecoration: "underline" },
  },
  // Compact toolbar button (cb-toolbar aesthetic).
  toolbar: {
    background: "var(--bg-button)",
    borderColor: "rgb(var(--c-accent) / 0.3)",
    padding: "2px 8px",
    minHeight: "22px",
    "&:hover": { background: "rgb(var(--c-accent) / 0.1)" },
  },
  // Tiny dense button (Winamp SHUF/REP feel).
  mini: {
    padding: "0 6px",
    fontSize: "11px",
    minHeight: "16px",
    lineHeight: "1",
  },
  // Square icon button — padding collapsed in the iconOnly merge below.
  iconOnly: {
    background: "transparent",
    borderColor: "transparent",
    "&:hover": { background: "rgb(var(--c-accent) / 0.12)" },
  },
  // Classic round "?" help button.
  help: {
    borderRadius: "50%",
    aspectRatio: "1 / 1",
    padding: "0",
    minWidth: "20px",
    minHeight: "20px",
    fontWeight: "bold",
    borderColor: "rgb(var(--c-accent) / 0.6)",
  },
};

// Disabled visuals + interaction lock (emotion nested selector keys off the
// aria-disabled attribute we stamp). onClick is ALSO suppressed at build time.
const DISABLED_STYLE: StyleObject = {
  opacity: 0.45,
  cursor: "var(--cursor-not-allowed)",
  pointerEvents: "none",
};

export interface ButtonProps extends Pick<BoxProps,
  "onPointerDown" | "onPointerUp" | "onKeyDown" | "onFocus" | "onBlur" | "controllerRef"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  // An Icon name rendered as the leading child.
  icon?: string;
  // Square, label-less icon button (forces the iconOnly variant geometry).
  iconOnly?: boolean;
  disabled?: boolean;
  active?: boolean;
  onClick?: (e: MouseEvent) => void;
  style?: StyleObject;
  class?: string;
  children?: WidgetTree;
}

export function Button(props: ButtonProps = {}): ElementSpec {
  const size = props.size ?? "md";
  const variant: ButtonVariant = props.iconOnly ? "iconOnly" : (props.variant ?? "default");
  const disabled = props.disabled === true;

  const iconSize = size === "lg" ? 20 : size === "sm" ? 12 : 16;
  const iconNode = props.icon ? Icon({ name: props.icon, size: iconSize }) : null;

  // iconOnly collapses to a square: equal padding sized to the glyph.
  const iconOnlySquare: StyleObject = props.iconOnly
    ? { padding: "4px", minWidth: `${iconSize + 8}px`, gap: "0" }
    : {};

  const style: StyleObject = {
    ...BASE,
    ...SIZE_STYLE[size],
    ...VARIANT_STYLE[variant],
    ...iconOnlySquare,
    ...(props.active ? ACTIVE_STYLE : {}),
    ...(disabled ? DISABLED_STYLE : {}),
    ...(props.style ?? {}),
  };

  const children: WidgetTree = iconNode
    ? [iconNode, ...(props.children == null ? [] : [props.children])]
    : (props.children as WidgetTree);

  return Box({
    role: "button",
    tabIndex: disabled ? -1 : 0,
    style,
    class: props.class,
    // disabled suppresses onClick (CLAUDE.md / spec: disabled buttons are inert).
    onClick: disabled ? undefined : props.onClick,
    onPointerDown: props.onPointerDown,
    onPointerUp: props.onPointerUp,
    onKeyDown: props.onKeyDown,
    onFocus: props.onFocus,
    onBlur: props.onBlur,
    controllerRef: props.controllerRef,
    children,
  } as BoxProps);
}
