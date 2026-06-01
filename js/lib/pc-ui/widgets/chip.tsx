// Chip widget — a removable token pill matched pixel-faithfully to v1's calendar
// attendee chip (js/apps/calendar/editor.js renderChips() +
// js/apps/calendar/style.css .cal-editor-attendee-chip / .cal-editor-attendee-x).
//
// A thin composition over the Box primitive: the pill geometry (accent-tinted
// fill, 1px accent border, 10px radius, 12px text, asymmetric 1px 4px 1px 8px
// padding) comes from chipRecipe (recipes/chip.ts — a declarative recipe, NOT a
// hand-rolled style spread); the widget layers the label, the optional trailing
// remove ×, and the call-site style. All colors are theme tokens (css/tokens.css).
//
// The remove affordance mirrors v1's `.cal-editor-attendee-x`: a borderless
// button carrying a `px-cancel` glyph at 11px that inherits the chip's text color
// and reddens on hover (rgb(201 58 58)). It renders only when `onRemove` is set.
//
// `data-chip` marks the pill for selector hooks (set directly on the JSX — the
// data-* passthrough). Reactive function children pass through verbatim (Box
// forwards `children` unchanged), so an accessor label survives uncalled.
//
// Pure data builder, no DOM (lives under js/lib/pc-ui/) — returns an inert
// ElementSpec.
import { Box } from "../primitives.ts";
import { Icon } from "./icon.tsx";
import { chipRecipe } from "../recipes/chip.ts";
import type { ElementSpec, StyleObject, WidgetTree } from "../types.ts";

export type ChipVariant = "solid" | "outline";

export interface ChipProps {
  /** The chip's label. A reactive accessor passes through verbatim. */
  label?: WidgetTree;
  /** Surface look: `solid` (accent-tinted fill, default) or `outline` (transparent). */
  variant?: ChipVariant;
  /**
   * When set, renders the trailing remove × and fires this on its click. Without
   * it the chip is a plain, non-removable label token.
   */
  onRemove?: (e: MouseEvent) => void;
  /** Tooltip/`title` for the remove ×; defaults to "Remove". */
  removeTitle?: string;
  /** Children render in place of `label` (e.g. a custom label + extra glyphs). */
  children?: WidgetTree;
  style?: StyleObject;
  class?: string;
}

// The remove × — v1's `.cal-editor-attendee-x`: a borderless, inherit-colored
// button (here a focusable Box, since Box is the event-carrying primitive) with
// a 0 2px pad and an 11px px-cancel glyph. Hover reddens via the emotion nested
// selector, matching v1's `:hover { color: rgb(201 58 58) }`. The "Remove" hint
// rides on `aria-label` (not a native `title`, which the desktop forbids).
const REMOVE_STYLE: StyleObject = {
  display: "inline-flex",
  alignItems: "center",
  padding: "0 2px",
  color: "inherit",
  background: "transparent",
  border: "none",
  cursor: "var(--cursor-pointer)",
  "&:hover": { color: "rgb(201 58 58)" },
};

export function Chip(props: ChipProps = {}): ElementSpec {
  const variant: ChipVariant = props.variant ?? "solid";
  const removeTitle = props.removeTitle ?? "Remove";

  const style: StyleObject = {
    ...chipRecipe({ variant }),
    ...(props.style ?? {}),
  };

  // The label is the children value if supplied, else the `label` prop — passed
  // as a single JSX expression child so a reactive accessor reaches the spec
  // uncalled (Box forwards `children` verbatim).
  const labelNode: WidgetTree = props.children ?? props.label;

  const remove = props.onRemove ? (
    <Box
      role="button"
      tabIndex={0}
      aria-label={removeTitle}
      style={REMOVE_STYLE}
      onClick={props.onRemove}
    >
      <Icon name="cancel" size={11} color="currentColor" />
    </Box>
  ) : null;

  return (
    <Box data-chip="" style={style} class={props.class}>
      {labelNode}
      {remove}
    </Box>
  ) as ElementSpec;
}
