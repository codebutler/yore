// Select widget — the styled drop-in replacement for a native <select> (spec
// §Widget catalog; v1 js/components/cb-select.js + css/base.css `cb-select`).
//
// Renders the CLOSED surface: an inline-block styled button showing the selected
// option's label, with a chevron-down glyph pinned at the right edge. v1's popup
// is the shared OS menu (openMenu) — a separate host/positioning concern, so the
// widget owns only the resting/open/disabled surface (the host wires the click →
// popup and flips the `open` state). Clicking the surface fires `onOpen`.
//
// The selected label comes from matching `value` against `options`; if no option
// matches, the surface is blank (mirrors v1, where an unknown value shows no
// label). A per-option `style` (e.g. a font-family preview) is mirrored onto the
// closed label so a font picker shows the chosen font in its own typeface — same
// as v1's closed-state label style mirroring.
//
// The chevron is an `&::after` pseudo (NOT a flow child), absolutely positioned
// at right: it's a 14px currentColor-masked glyph at opacity 0.55, pinned
// vertically centered — a faithful port of v1's `cb-select::after`. The box
// model / typography / state styling come from selectRecipe (recipes/select.ts);
// the widget layers width + the call-site style.
//
// EMOTION-ONLY, data-* HOOKS (v2 CSS model — no .cb-*/px-* classes): the root
// carries [data-select] and, when open, [data-open], set DIRECTLY on the JSX
// (the data-* passthrough); selection of the displayed option is intrinsic (the
// rendered label), not a DOM attr. Token-only colors, var(--cursor-*). Pure data
// builder, no DOM (lives under js/lib/pc-ui/).
import { Box, Text } from "../primitives.ts";
import { selectRecipe } from "../recipes/select.ts";
import { resolveIconUrl } from "../recipes/icon.ts";
import { dataAriaAttrs } from "../primitives/spec.ts";
import type { ElementSpec, StyleObject } from "../types.ts";

// The chevron-down-2 glyph — the exact pixelarticons SVG v1's `::after` masks.
const CHEVRON_URL = resolveIconUrl("chevron-down-2");

/** One selectable option. `style` (e.g. `{ fontFamily }`) previews on both the
 *  popup row and the closed label when this option is current. */
export interface SelectOption {
  value: string;
  label: string;
  style?: StyleObject;
}

export interface SelectProps {
  /** The currently-selected option value (matched against `options`). */
  value?: string;
  options: SelectOption[];
  /** True while the host's popup is open — shows the accent focus outline. */
  open?: boolean;
  disabled?: boolean;
  /** Fires on click; the host opens the option popup (openMenu) in response. */
  onOpen?: (e: MouseEvent) => void;
  /** Fixed width (px); omit to size to the widest content. */
  width?: number;
  style?: StyleObject;
  /** `data-*` selector hooks — forwarded to the button element (the query surface). */
  [key: `data-${string}`]: string | undefined;
}

export function Select(props: SelectProps): ElementSpec {
  const disabled = props.disabled === true;
  const variant = disabled ? "disabled" : props.open ? "open" : "rest";

  const current = props.options.find((o) => o.value === props.value);
  const labelText = current?.label ?? "";

  // The chevron pseudo — pinned at right, vertically centered, currentColor mask
  // at opacity 0.55 (v1 `cb-select::after`). Quote the URL so paths with parens
  // stay valid; a null url (unresolvable glyph) drops the mask cleanly.
  const chevronMask = CHEVRON_URL
    ? `url("${CHEVRON_URL}") center / contain no-repeat`
    : undefined;
  const afterStyle: StyleObject = {
    content: '""',
    position: "absolute",
    right: "3px",
    top: "50%",
    width: "14px",
    height: "14px",
    marginTop: "-7px",
    background: "currentColor",
    opacity: 0.55,
    pointerEvents: "none",
    ...(chevronMask ? { WebkitMask: chevronMask, mask: chevronMask } : {}),
  };

  const style: StyleObject = {
    ...selectRecipe({ variant }),
    // The closed-state label is a single line — never wrap a multi-word option
    // ("Fit width") to two rows when the fixed width is tight (v1 selects nowrap).
    whiteSpace: "nowrap",
    "&::after": afterStyle,
    ...(props.width != null ? { width: `${props.width}px` } : {}),
    ...props.style,
  };

  return (
    <Box
      {...dataAriaAttrs(props)}
      role="button"
      tabIndex={disabled ? -1 : 0}
      data-select=""
      data-open={props.open ? "" : undefined}
      aria-expanded={props.open ? "true" : undefined}
      aria-disabled={disabled ? "true" : undefined}
      style={style}
      onClick={disabled ? undefined : props.onOpen}
    >
      {/* The closed-state label carries the current option's per-option style
          (font preview), so it renders in its own typeface when shut. */}
      <Text style={current?.style}>{labelText}</Text>
    </Box>
  );
}
