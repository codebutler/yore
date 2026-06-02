// Progress widget — the flat retro accent-tinted bar (spec §Data widgets;
// Phase "widget pixel parity"). Re-creates v1's native `<progress>` look
// (css/base.css `progress` + `::-webkit/-moz-progress-*`, lines ~374-403) in the
// emotion-only model: instead of a native `<progress>` (which carries a
// browser-painted inner pseudo-element we can't fully reach), WE paint the track
// (bordered tint box) plus an inner value/hatch fill — so the bar is pixel-ours
// end-to-end, no native inner residual.
//
// API (visuals only — no behaviors/events):
//   value  — fraction 0..1; omitted/null/undefined → INDETERMINATE (diagonal
//            hatch, v1's no-`value` form).
//   max    — denominator for a non-fractional `value` (default 1, mirrors the
//            v1 markup's `max="1"`); the fill is clamp(value/max, 0, 1).
//   size   — "default" (8px track) | "thin" (4px). The recipe's height axis.
//   width  — convenience for the common fixed-width case (else use `style`).
//
// Composes progressTrackRecipe / progressValueRecipe (recipes/progress.ts) over
// Boxes; carries a [data-progress] query hook (Box only carries BOX_ATTRS, so it
// is stamped here — same idiom as Statusbar/Toolbar). Pure data builder, no DOM.
import { Box } from "../primitives.ts";
import {
  progressTrackRecipe,
  progressValueRecipe,
  progressIndeterminateBackground,
} from "../recipes/progress.ts";
import type { ElementSpec, StyleObject } from "../types.ts";

export type ProgressSize = "default" | "thin";

export interface ProgressProps {
  value?: number | null;
  max?: number;
  size?: ProgressSize;
  width?: number | string;
  style?: StyleObject;
}

export function Progress(props: ProgressProps = {}): ElementSpec {
  const size = props.size ?? "default";
  const indeterminate = props.value == null;
  const max = props.max ?? 1;
  // `indeterminate` being false guarantees props.value is a number, but TS can't
  // narrow through a boolean variable — ?? 0 satisfies the type without a cast.
  const frac = indeterminate ? 0 : Math.max(0, Math.min(1, (props.value ?? 0) / max));

  const widthStyle: StyleObject =
    props.width == null
      ? {}
      : { width: typeof props.width === "number" ? `${props.width}px` : props.width };

  const trackStyle: StyleObject = {
    ...progressTrackRecipe({ size }),
    // Indeterminate paints the hatch as the track background (v1 puts it on the
    // `::-webkit-progress-bar`); determinate keeps the recipe's flat tint.
    ...(indeterminate ? { background: progressIndeterminateBackground } : {}),
    ...widthStyle,
    ...props.style,
  };

  const spec = (
    <Box style={trackStyle}>
      {indeterminate ? null : (
        <Box style={{ ...progressValueRecipe(), width: `${frac * 100}%` }} />
      )}
    </Box>
  );
  // [data-progress] is the query hook (Box's spec builder only carries the
  // BOX_ATTRS allowlist, so stamp it directly — same idiom as Statusbar).
  spec.attrs = { ...spec.attrs, "data-progress": "" };
  return spec;
}
