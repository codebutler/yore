// ToolButton widget — an icon-forward button for the Toolbar strip (spec §UI
// custom-elements cb-tool-button; Phase-2 plan Task 6). A faithful emotion port
// of v1's `.cb-toolbar-btn--icon` (css/base.css): borderless/transparent until
// hover, where it gains an accent border + accent tint; the pressed/toggled
// look shows via a [data-active] attribute hook + the `&[data-active]` emotion
// branch (data-* is the v2 state surface — NOT v1's .is-active class).
//
// Composes Button({ variant: "toolbar" }) for the base toolbar geometry/font,
// then layers the icon-only chrome (transparent border, hover tint, active
// branch, disabled lock). The glyph comes from the Icon widget (via Button's
// `icon` prop). `title` is the hover tooltip — carried on the spec.host.tooltip
// channel (the system per-element tooltip manager wires it), NEVER a native
// title="" (CLAUDE.md §UI primitives: native title breaks the desktop illusion).
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/). Authored in JSX: a
// `<Button>` (capitalized) routes through jsx() → Button(props), so the emitted
// inert ElementSpec is identical to the prior direct `Button({...})` call; the
// post-build attr/host stamps stay verbatim host-realm spec wiring.
import { Button } from "./button.tsx";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export interface ToolButtonProps {
  // Glyph name resolved by the Icon widget (recipes/icon.ts).
  icon?: string;
  // Pressed/toggled state — surfaced via [data-active] + the &[data-active]
  // emotion branch (the v2 state hook; replaces v1's .is-active class).
  active?: boolean;
  disabled?: boolean;
  onClick?: (e: MouseEvent) => void;
  // Hover tooltip — routed to spec.host.tooltip (per-element manager), not a
  // native title="".
  title?: string;
  style?: StyleObject;
  children?: WidgetTree;
}

// Icon-forward toolbar button chrome — verbatim port of v1's
// `.cb-toolbar-btn--icon` rule. Transparent until hover (accent border + tint);
// the [data-active] branch is the pressed look (accent fill + border). Disabled
// dims + locks pointer events. The active styling is driven by the data-attr
// (set below), NOT passed through to Button's inline `active` path — so the
// [data-active] hook is the single source of the pressed look.
const TOOL_BUTTON_STYLE: StyleObject = {
  width: "24px",
  height: "22px",
  padding: "0",
  minWidth: "24px",
  minHeight: "22px",
  gap: "0",
  border: "1px solid transparent",
  borderColor: "transparent",
  background: "transparent",
  "&:hover": {
    borderColor: "rgb(var(--c-accent) / 0.55)",
    color: "rgb(var(--c-accent))",
  },
  "&[data-active]": {
    background: "rgb(var(--c-accent) / 0.22)",
    borderColor: "rgb(var(--c-accent) / 0.7)",
  },
};

export function ToolButton(props: ToolButtonProps = {}): ElementSpec {
  const disabled = props.disabled === true;
  const style: StyleObject = {
    ...TOOL_BUTTON_STYLE,
    ...(props.style ?? {}),
  };

  // <Button> (capitalized) routes through jsx() → Button(props), producing the
  // SAME Box-based ElementSpec as the prior `Button({...})` direct call. The
  // single `{props.children}` expression child sets props.children verbatim
  // (undefined when absent) — so a label child / reactive function child reaches
  // Button (and thence Box) uncalled, exactly as before.
  const spec = (
    <Button
      variant="toolbar"
      icon={props.icon}
      disabled={disabled}
      onClick={props.onClick}
      style={style}
    >
      {props.children}
    </Button>
  ) as ElementSpec;

  // [data-active] is the state/query hook the &[data-active] branch keys off
  // (the v2 replacement for v1's .is-active class). Button returns a Box-based
  // spec whose attr allowlist doesn't carry it, so stamp it here (same pattern
  // as widgets/statusbar.ts).
  if (props.active) spec.attrs = { ...(spec.attrs ?? {}), "data-active": "" };
  // Hover tooltip rides the host channel (per-element tooltip manager wires it),
  // never a native title="" — see widgets/tooltip.ts / primitives-impl applyTooltip.
  if (props.title !== undefined) {
    spec.host = { ...(spec.host ?? {}), tooltip: { text: props.title } };
  }
  return spec;
}
