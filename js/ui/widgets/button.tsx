// Button widget — 9 variants × 3 sizes (spec §Widget catalog; all 9 variants
// ship).
//
// A thin composition over the Box primitive: the variant matrix comes from
// buttonRecipe (recipes/button.ts — declarative recipe, NOT a hand-rolled map);
// the widget layers the size axis, the iconOnly square, the active/disabled
// states, and the call-site style. Hover / active are emotion nested selectors
// (`&:hover`, `&:active`) carried inside the recipe's style blocks. All colors
// come from the theme tokens (css/tokens.css). An `icon` prop renders an Icon
// child; `iconOnly` collapses padding to a square.
//
// MERGE ORDER (size BEFORE the recipe blob): the recipe baseStyle carries no
// geometry, so size and base never conflict; applying size first lets the
// geometry-defining variants (link/mini/toolbar/help) win over the size prop —
// which the recipe's own size-after-variant order could not express.
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/). Authored in JSX: a
// `<Box>` (capitalized) routes through jsx() → Box(props), and `<Icon/>` →
// Icon(props), so the emitted inert ElementSpec is identical to the prior
// direct function-call composition.
import { Box } from "../primitives.ts";
import { dataAriaAttrs } from "../primitives/spec.ts";
import { Icon } from "./icon.tsx";
import { buttonRecipe } from "../recipes/button.ts";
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

// Pressed/toggled look — merged inline when `active` is set (no DOM attr needed,
// keeping Button a pure composition over Box's existing prop surface).
const ACTIVE_STYLE: StyleObject = {
  background: "rgb(var(--c-accent) / 0.18)",
  borderColor: "rgb(var(--c-accent) / 0.5)",
};

// Disabled visuals + interaction lock. Mirrors v1 `button:disabled`
// (css/base.css): dim to 0.45, not-allowed cursor, and reset the fill back to
// the neutral --bg-button so a disabled primary/danger reverts to the plain
// look (v1 explicitly re-asserts background here). onClick is ALSO suppressed
// at build time.
const DISABLED_STYLE: StyleObject = {
  opacity: 0.45,
  cursor: "var(--cursor-not-allowed)",
  pointerEvents: "none",
  background: "var(--bg-button)",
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
  /** `data-*` selector hooks set directly on JSX, forwarded to the element's attrs. */
  [key: `data-${string}`]: string | undefined;
  /** `aria-*` accessibility attributes set directly on JSX, forwarded to the element's attrs. */
  [key: `aria-${string}`]: string | undefined;
}

export function Button(props: ButtonProps = {}): ElementSpec {
  const size = props.size ?? "md";
  const variant: ButtonVariant = props.iconOnly ? "iconOnly" : (props.variant ?? "default");
  const disabled = props.disabled === true;

  // Toolbar buttons use a 14px glyph (v1 `cb-toolbar > button .px-icon` = 14×14) —
  // the single enforced toolbar icon size, so every ToolButton / variant="toolbar"
  // is consistent regardless of the app. Other variants track the size axis.
  const iconSize = variant === "toolbar" ? 14 : size === "lg" ? 20 : size === "sm" ? 12 : 16;
  const iconNode = props.icon ? <Icon name={props.icon} size={iconSize} /> : null;

  // iconOnly collapses to a square: equal padding sized to the glyph.
  const iconOnlySquare: StyleObject = props.iconOnly
    ? { padding: "4px", minWidth: `${iconSize + 8}px`, gap: "0" }
    : {};

  // size BEFORE the recipe blob (see file header): baseStyle has no geometry, so
  // size fills padding/font-size/min-height while geometry-defining variants
  // (link/mini/toolbar/help) still win.
  const style: StyleObject = {
    ...SIZE_STYLE[size],
    ...buttonRecipe({ variant }),
    ...iconOnlySquare,
    ...(props.active ? ACTIVE_STYLE : {}),
    ...(disabled ? DISABLED_STYLE : {}),
    ...props.style,
  };

  // When there's a leading icon, children become a [icon, ...label?] array;
  // otherwise the raw children value passes through verbatim (so a single
  // string/accessor child reaches the spec unwrapped — and reactive FUNCTION
  // children survive uncalled). This computed value is handed to <Box> as a
  // single JSX expression child, so jsx() sets props.children to it exactly,
  // and Box forwards it to buildSpec unchanged → the emitted spec is identical
  // to the prior `Box({ …, children })` direct call.
  const children: WidgetTree = iconNode
    ? [iconNode, ...(props.children == null ? [] : [props.children])]
    : props.children;

  return (
    <Box
      {...dataAriaAttrs(props)}
      role="button"
      tabIndex={disabled ? -1 : 0}
      style={style}
      class={props.class}
      // disabled suppresses onClick (CLAUDE.md / spec: disabled buttons are inert).
      onClick={disabled ? undefined : props.onClick}
      onPointerDown={props.onPointerDown}
      onPointerUp={props.onPointerUp}
      onKeyDown={props.onKeyDown}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      controllerRef={props.controllerRef}
    >
      {children}
    </Box>
  );
}
